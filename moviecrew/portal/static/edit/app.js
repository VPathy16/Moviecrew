// Wires the editor together: document (store), playback (transport), media
// proxies, and the panels. The film comes from `?project=<id>`.

import {
  bladeTarget,
  clipAt,
  clipIndex,
  insertionPoint,
  lastFrame,
  newClip,
  nextCut,
  fadeLevel,
  scenes,
  previousCut,
  primaryMediaIds,
} from './model.js';
import { createStore } from './store.js';
import { createTransport, createVideoPlayer } from './transport.js';
import { buildLabels, createMediaService } from './media.js';
import { createViewer } from './viewer.js';
import { createTimeline } from './timeline.js';
import { createBrowser } from './browser.js';
import { createImport } from './import.js';
import { createStory } from './story.js';
import { createInspector } from './inspector.js';
import { installKeys, renderHelp } from './keys.js';
import { createClipMenu } from './menu.js';
import { createAiTools } from './ai.js';
import { createSound } from './sound.js';
import { createLayers } from './layers.js';
import { createCharacterFromFrame } from './character.js';

const $ = (id) => document.getElementById(id);
const EXPORT_POLL_MS = 2000;

function newId() {
  if (crypto.randomUUID) return crypto.randomUUID().replace(/-/g, '');
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function getJson(url) {
  const response = await fetch(url);
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { status: response.status, body };
}

// ---- no film chosen: list films --------------------------------------------------

async function showLanding(message) {
  document.title = 'Final edit · MovieCrew';
  $('landing').hidden = false;
  $('editor').hidden = true;
  if (message) $('landing-message').textContent = message;
  const list = $('landing-films');
  list.replaceChildren();
  try {
    const { status, body } = await getJson('/api/projects');
    const films = status === 200 && body ? body.projects || [] : [];
    if (!films.length) {
      const li = document.createElement('li');
      li.className = 'muted';
      li.textContent = 'There are no films yet. Start one in the studio.';
      list.append(li);
      return;
    }
    for (const film of films) {
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.href = `/edit?project=${encodeURIComponent(film.id)}`;
      const title = document.createElement('span');
      title.textContent = film.title || 'Untitled film';
      const updated = document.createElement('small');
      updated.textContent = film.updated ? `Updated ${film.updated}` : '';
      a.append(title, updated);
      li.append(a);
      list.append(li);
    }
  } catch {
    $('landing-message').textContent = 'Could not reach the server to list films.';
  }
}

// ---- the editor ---------------------------------------------------------------------

async function startEditor(project) {
  const projectInfo = await getJson(`/api/projects/${encodeURIComponent(project)}`).catch(() => ({ status: 0 }));
  if (projectInfo.status === 404) {
    showLanding('That film was not found. Choose another one.');
    return;
  }
  if (projectInfo.status !== 200) {
    showLanding('Could not open that film. Check that the server is running, then reload.');
    return;
  }
  $('landing').hidden = true;
  $('editor').hidden = false;
  const title = projectInfo.body.project?.title || 'Untitled film';
  $('film-title').textContent = title;
  document.title = `${title} · Final edit`;
  $('studio-link').href = `/studio?project=${encodeURIComponent(project)}`;

  // ---- state -----------------------------------------------------------------------
  let items = []; // finished videos
  let labels = buildLabels(projectInfo.body.project, []);
  let selectedClip = null;
  const getLabels = () => labels;

  const store = createStore({ project, fetch: window.fetch.bind(window) });
  const getSequence = () => store.sequence;
  const getRate = () => (store.sequence ? store.sequence.rate : { num: 24, den: 1 });

  const media = createMediaService({
    project,
    fetch: window.fetch.bind(window),
    getRate,
    onChange: (id) => {
      viewer.mediaChanged(id);
      transport.sourcesChanged();
      scheduleRender();
    },
  });

  // Gain above 0 dB needs Web Audio; the context is created on the first play
  // (a user gesture), as browsers require.
  let audioContext = null;
  const audio = {
    context() {
      if (!audioContext && window.AudioContext) audioContext = new AudioContext();
      return audioContext;
    },
    resume() {
      if (audioContext && audioContext.state === 'suspended') audioContext.resume();
    },
  };
  const players = [$('player-a'), $('player-b')].map((video) => createVideoPlayer(video, { getRate, audio }));
  let made = 0;
  const transport = createTransport({ createPlayer: () => players[made++], resolveSource: (id) => media.resolveSource(id) });

  const viewer = createViewer({
    elements: {
      stage: $('viewer-stage'),
      canvas: $('viewer-canvas'),
      overlay: $('viewer-overlay'),
      message: $('viewer-message'),
      retry: $('viewer-retry'),
      timecode: $('timecode'),
      mode: $('viewer-mode'),
      play: $('play'),
      stepBack: $('step-back'),
      stepForward: $('step-fwd'),
      duration: $('film-duration'),
    },
    transport,
    media,
    getSequence,
  });

  function select(id) {
    if (selectedClip === id) return;
    selectedClip = id;
    if (id) {
      sound.clearSelection();
      layers.clearSelection();
    }
    timeline.updateSelection();
    inspector.render();
    updateToolbar();
  }

  // Send commands; whatever happens, the timeline ends up showing the server's film.
  async function edit(commands, label) {
    const outcome = await store.dispatch(commands, label);
    if (!outcome.ok) scheduleRender();
    return outcome;
  }

  const timeline = createTimeline({
    elements: {
      scroll: $('tl-scroll'),
      content: $('tl-content'),
      ruler: $('tl-ruler'),
      track: $('tl-track'),
      marker: $('tl-marker'),
      skimmer: $('tl-skimmer'),
      playhead: $('tl-playhead'),
      empty: $('tl-empty'),
    },
    transport,
    media,
    labels: getLabels,
    getSequence,
    getSelected: () => selectedClip,
    select,
    edit,
    onRender: () => {
      sound.render();
      layers.render();
    },
  });

  // Sound rows under the picture, the Sounds tab in Media and their inspector.
  const sound = createSound({
    project,
    elements: {
      lanes: $('tl-lanes'),
      list: $('sound-list'),
      empty: $('sound-empty'),
      upload: $('sound-upload'),
      file: $('sound-file'),
      addButtons: { music: $('add-music'), dialogue: $('add-dialogue'), effects: $('add-effects') },
      inspector: $('sound-inspector'),
    },
    transport,
    getScale: () => timeline.scale,
    getSequence,
    edit,
    setStatus: (text, tone) => setStatus(text, tone),
    newId,
    onSelect: () => {
      select(null);
      layers.clearSelection();
    },
    onChange: () => updateToolbar(),
  });

  // AI edit layers: video lanes over the storyline, their dialog and inspector.
  const layers = createLayers({
    project,
    elements: {
      rows: $('tl-layers'),
      content: $('tl-content'),
      band: $('tl-range'),
      bandLabel: $('tl-range-label'),
      player: $('player-layer'),
      badge: $('layer-badge'),
      inspector: $('layer-inspector'),
      dialog: {
        dialog: $('layer-dialog'),
        form: $('layer-form'),
        title: $('layer-title'),
        icon: $('layer-icon'),
        intro: $('layer-intro'),
        from: $('layer-from'),
        to: $('layer-to'),
        length: $('layer-length'),
        relight: $('layer-relight'),
        kinds: document.querySelector('#layer-form .layer-kinds'),
        rangeBox: document.querySelector('#layer-form .layer-range'),
        promptBox: $('layer-prompt-box'),
        modelRow: document.querySelector('#layer-form .layer-model-row'),
        areaBox: $('layer-area-box'),
        areaCanvas: $('layer-area-canvas'),
        areaText: $('layer-area-text'),
        feather: $('layer-feather'),
        presets: $('layer-presets'),
        lights: $('layer-lights'),
        addLight: $('layer-add-light'),
        promptLabel: $('layer-prompt-label'),
        prompt: $('layer-prompt'),
        model: $('layer-model'),
        dissolve: $('layer-dissolve'),
        note: $('layer-note'),
        cancel: $('layer-cancel'),
        submit: $('layer-submit'),
      },
    },
    transport,
    media,
    getScale: () => timeline.scale,
    getSequence,
    getItem: (id) => items.find((item) => item.id === id) ?? null,
    labelFor: (clip) => labels.get(clip.takes[clip.active].media_id)?.code ?? null,
    edit,
    setStatus: (text, tone) => setStatus(text, tone),
    newId,
    loadVideos: () => loadVideos(),
    onSelect: () => {
      select(null);
      sound.clearSelection();
    },
    onChange: () => updateToolbar(),
  });
  for (const [tab, pane] of [['tab-videos', 'videos-pane'], ['tab-sounds', 'sounds-pane']]) {
    $(tab).addEventListener('click', () => {
      for (const [otherTab, otherPane] of [['tab-videos', 'videos-pane'], ['tab-sounds', 'sounds-pane']]) {
        $(otherTab).setAttribute('aria-selected', otherTab === tab ? 'true' : 'false');
        $(otherPane).hidden = otherPane !== pane;
      }
    });
  }

  const inspector = createInspector({
    body: $('inspector-body'),
    media,
    labels: getLabels,
    getSequence,
    getSelected: () => selectedClip,
    edit,
  });

  // ---- browser actions --------------------------------------------------------------
  function framesFor(mediaId) {
    const frames = media.frames(mediaId);
    if (!frames) {
      setStatus('The length of that video is not known yet; try again in a moment.', 'error');
      return null;
    }
    return frames;
  }

  const browser = createBrowser({
    elements: { list: $('browser-list'), empty: $('browser-empty'), append: $('append'), insert: $('insert'), addTake: $('add-take') },
    media,
    labels: getLabels,
    canAddTake: () => Boolean(selectedClip),
    actions: {
      async append(mediaId) {
        const frames = framesFor(mediaId);
        if (!frames) return;
        const clip = newClip(newId(), mediaId, frames);
        const outcome = await edit([{ op: 'insert_clip', index: store.sequence.primary.length, clip }], 'Append clip');
        if (outcome.ok) select(clip.id);
      },
      async insert(mediaId) {
        const frames = framesFor(mediaId);
        if (!frames) return;
        const clip = newClip(newId(), mediaId, frames);
        const point = insertionPoint(store.sequence, transport.playhead);
        const commands = [];
        if (point.split) commands.push({ op: 'split_clip', clip_id: point.split.clip_id, frame: point.split.frame, new_id: newId() });
        commands.push({ op: 'insert_clip', index: point.index, clip });
        const outcome = await edit(commands, 'Insert clip');
        if (outcome.ok) select(clip.id);
      },
      async addTake(mediaId) {
        if (!selectedClip) return;
        const frames = framesFor(mediaId);
        if (!frames) return;
        await edit([{ op: 'add_take', clip_id: selectedClip, take: { media_id: mediaId, source_in: 0, source_out: frames } }], 'Add take');
      },
    },
  });

  // ---- toolbar ------------------------------------------------------------------------
  const canvasControls = { aspect: $('canvas-aspect'), fit: $('canvas-fit'), resolution: $('canvas-resolution') };

  function updateToolbar() {
    const sequence = store.sequence;
    $('undo').disabled = !store.canUndo;
    $('redo').disabled = !store.canRedo;
    $('delete').disabled = !selectedClip && !sound.selected && !layers.selected;
    $('inspector-body').hidden = Boolean(sound.selected || layers.selected);
    $('ai-tools').disabled = !selectedClip;
    $('layer-tool').disabled = !sequence || !sequence.primary.length;
    $('frame-character').disabled = !sequence || !sequence.primary.length;
    $('blade').disabled = !sequence || !bladeTarget(sequence, transport.playhead);
    $('export').disabled = !sequence || !sequence.primary.length || exportState.busy;
    if (sequence) {
      canvasControls.aspect.value = sequence.canvas.aspect_ratio;
      canvasControls.fit.value = sequence.canvas.fit;
      canvasControls.resolution.value = sequence.canvas.resolution;
      $('export-aspect').value = sequence.canvas.aspect_ratio;
      $('export-fit').value = sequence.canvas.fit;
      if ($('export-dialog').open) describeSize();
    }
    browser.updateButtons();
    const info = $('selection-info');
    if (sequence && selectedClip) {
      const index = clipIndex(sequence, selectedClip);
      info.textContent = index >= 0 ? `Clip ${index + 1} of ${sequence.primary.length} selected` : '';
    } else {
      info.textContent = sequence ? `${sequence.primary.length} clip${sequence.primary.length === 1 ? '' : 's'}` : '';
    }
  }

  for (const control of Object.values(canvasControls)) {
    control.addEventListener('change', () => {
      edit([{ op: 'set_canvas', aspect_ratio: canvasControls.aspect.value, fit: canvasControls.fit.value, resolution: canvasControls.resolution.value }], 'Change canvas');
    });
  }

  function undo() {
    store.undo();
  }
  function redo() {
    store.redo();
  }
  function blade() {
    const target = bladeTarget(store.sequence, transport.playhead);
    if (!target) {
      setStatus('Nothing to blade: put the playhead inside a clip, after its first frame.', 'warning');
      return;
    }
    edit([{ op: 'split_clip', clip_id: target.clip_id, frame: target.frame, new_id: newId() }], 'Blade');
  }
  async function deleteClip() {
    if (sound.selected) {
      await sound.deleteSelected();
      return;
    }
    if (layers.selected) {
      await layers.deleteSelected();
      return;
    }
    const sequence = store.sequence;
    if (!selectedClip || clipIndex(sequence, selectedClip) < 0) return;
    const index = clipIndex(sequence, selectedClip);
    // A shot's AI layers were made from it, so they go with it (one undoable step).
    const outcome = await edit([...layers.layersOfShot(selectedClip), { op: 'remove_clip', clip_id: selectedClip }], 'Delete clip');
    if (outcome.ok) {
      const primary = store.sequence.primary;
      select(primary[Math.min(index, primary.length - 1)]?.id ?? null);
      timeline.focusSelected();
    }
  }
  function cycleTake() {
    const sequence = store.sequence;
    const index = selectedClip ? clipIndex(sequence, selectedClip) : -1;
    if (index < 0) {
      setStatus('Select a clip first; Y switches its take.', 'warning');
      return;
    }
    const clip = sequence.primary[index];
    if (clip.takes.length < 2) {
      setStatus('This clip has only one take. Add another from Media with “Add as take”.', 'warning');
      return;
    }
    edit([{ op: 'select_take', clip_id: clip.id, index: (clip.active + 1) % clip.takes.length }], 'Next take');
  }
  function toggleSkim() {
    timeline.setSkimming(!timeline.skimming);
    $('skim').setAttribute('aria-pressed', timeline.skimming ? 'true' : 'false');
    setStatus(timeline.skimming ? 'Skimming on' : 'Skimming off');
  }
  const help = $('help');
  function toggleHelp(force) {
    const open = force ?? help.hidden;
    help.hidden = !open;
    $('help-toggle').setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  renderHelp($('help-list'));

  $('undo').addEventListener('click', undo);
  $('redo').addEventListener('click', redo);
  $('blade').addEventListener('click', blade);
  $('delete').addEventListener('click', deleteClip);
  $('zoom-in').addEventListener('click', () => timeline.zoomIn());
  $('zoom-out').addEventListener('click', () => timeline.zoomOut());
  $('zoom-fit').addEventListener('click', () => timeline.zoomFit());
  $('skim').addEventListener('click', toggleSkim);
  $('help-toggle').addEventListener('click', () => toggleHelp());
  document.addEventListener('pointerdown', (event) => {
    if (!help.hidden && !help.contains(event.target) && event.target !== $('help-toggle')) toggleHelp(false);
  });

  // ---- export ---------------------------------------------------------------------------
  const exportState = { busy: false, id: null, timer: null };

  function showExport(item) {
    const status = $('export-status');
    const link = $('export-link');
    link.hidden = true;
    if (!item) {
      status.textContent = '';
      return;
    }
    if (item.status === 'complete') {
      status.textContent = 'Export ready.';
      link.href = `/api/projects/${encodeURIComponent(project)}/film-media/${encodeURIComponent(item.id)}?download=true`;
      link.textContent = 'Download';
      link.hidden = false;
    } else if (item.status === 'failed') {
      status.textContent = `Export failed: ${item.error || 'unknown error'}`;
    } else {
      status.textContent = 'Exporting…';
    }
    status.title = status.textContent;
  }

  function pollExport(id) {
    clearTimeout(exportState.timer);
    exportState.id = id;
    exportState.busy = true;
    updateToolbar();
    exportState.timer = setTimeout(async () => {
      const { status, body } = await getJson(`/api/projects/${encodeURIComponent(project)}/videos`).catch(() => ({ status: 0 }));
      const item = status === 200 ? (body.items || []).find((i) => i.id === id) : null;
      if (item) showExport(item);
      if (!item || !['complete', 'failed', 'uncertain'].includes(item.status)) {
        pollExport(id);
        return;
      }
      exportState.busy = false;
      updateToolbar();
      $('export-start').disabled = false;
      if (exportDialog.open) refreshExportList();
      if (item.status === 'complete') setStatus('Export finished. Use Download to save the film.');
    }, EXPORT_POLL_MS);
  }

  // The export dialog: canvas size/shape/fit (the sequence's canvas, so the
  // export matches the viewer), encoder quality, an optional AI upscale of the
  // finished film, and every past export with its downloads.
  const exportDialog = $('export-dialog');
  const SETTINGS_KEY = 'moviecrew-export-settings';
  const SIZE_EDGE = { '480p': 480, '720p': 720, '1080p': 1080, '1440p': 1440, '4K': 2160 };
  let exportList = [];
  let upscaleReady = { ok: false, why: 'Checking AI upscale…' };

  function savedSettings() {
    try {
      return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {};
    } catch {
      return {};
    }
  }
  function rememberSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify({
        quality: $('export-quality').value, upscale: $('export-upscale').checked,
        factor: $('export-factor').value, mode: $('export-mode').value,
      }));
    } catch { /* private mode: settings just aren't remembered */ }
  }
  {
    const saved = savedSettings();
    if (saved.quality) $('export-quality').value = saved.quality;
    if (saved.factor) $('export-factor').value = saved.factor;
    if (saved.mode) $('export-mode').value = saved.mode;
    $('export-upscale').checked = Boolean(saved.upscale);
  }

  // The sharpest of the film's clips, by short edge; 0 when none is known.
  function sourceEdge() {
    const sequence = store.sequence;
    if (!sequence) return 0;
    let edge = 0;
    for (const id of primaryMediaIds(sequence)) {
      const item = items.find((i) => i.id === id);
      if (item && item.width && item.height) edge = Math.max(edge, Math.min(item.width, item.height));
    }
    return edge;
  }

  function describeSize() {
    const edge = sourceEdge();
    const chosen = SIZE_EDGE[canvasControls.resolution.value] || 720;
    for (const option of canvasControls.resolution.options) {
      const over = edge && SIZE_EDGE[option.value] > edge * 1.05;
      option.textContent = option.value + (edge && Math.abs(SIZE_EDGE[option.value] - edge) <= edge * 0.05 ? ' · your clips' : over ? ' · stretched' : '');
    }
    $('export-size-note').textContent = !edge ? ''
      : chosen > edge * 1.05
        ? `Your clips are about ${edge}p, so ${canvasControls.resolution.value} only stretches them. For real extra detail, tick AI upscale below.`
        : `Your clips are about ${edge}p.`;
  }

  function describeUpscale() {
    const box = $('export-upscale');
    box.disabled = !upscaleReady.ok;
    if (!upscaleReady.ok) box.checked = false;
    $('export-upscale-options').hidden = !box.checked;
    const note = $('export-note');
    note.removeAttribute('data-tone');
    if (!upscaleReady.ok) {
      note.textContent = upscaleReady.why;
    } else if (box.checked) {
      note.textContent = `After the export, FLUX makes a ${$('export-factor').value}× larger copy through OpenRouter (paid; the cost depends on size and length). You get both files.`;
      note.dataset.tone = 'warning';
    } else {
      note.textContent = 'Exports run on this computer and cost nothing.';
    }
  }

  async function checkUpscale() {
    const { status, body } = await getJson(`/api/projects/${encodeURIComponent(project)}/enhancement-options`).catch(() => ({ status: 0 }));
    if (status !== 200) upscaleReady = { ok: false, why: 'Could not check AI upscale. Plain exports still work.' };
    else if (!body.upscale_configured) upscaleReady = { ok: false, why: 'AI upscale needs OpenRouter: connect it in the studio’s Settings.' };
    else if (!body.storage_ready) upscaleReady = { ok: false, why: 'AI upscale needs media storage: connect it in the studio’s Settings.' };
    else upscaleReady = { ok: true, max: body.upscale_max_seconds || 300 };
    describeUpscale();
  }

  function sizeText(item) {
    return item.width && item.height ? `${item.width}×${item.height}` : '';
  }
  function download(item, label) {
    const link = document.createElement('a');
    link.href = `/api/projects/${encodeURIComponent(project)}/film-media/${encodeURIComponent(item.id)}?download=true`;
    link.textContent = label;
    return link;
  }
  const QUALITY_NAME = { standard: 'Standard', high: 'High', best: 'Best' };

  function renderExportList() {
    const list = $('export-items');
    list.replaceChildren();
    const exports = exportList.filter((i) => i.kind === 'export').sort((a, b) => (b.created || 0) - (a.created || 0));
    if (!exports.length) {
      const empty = document.createElement('li');
      empty.className = 'export-empty';
      empty.textContent = 'No exports yet.';
      list.append(empty);
      return;
    }
    for (const item of exports) {
      const row = document.createElement('li');
      const line = document.createElement('div');
      line.className = 'export-line';
      const what = document.createElement('span');
      const when = item.created ? new Date(item.created * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'Export';
      const quality = QUALITY_NAME[item.settings?.quality] || 'Standard';
      what.append(when);
      const detail = document.createElement('small');
      detail.textContent = ' · ' + [sizeText(item), quality, item.status === 'complete' ? '' : item.status].filter(Boolean).join(' · ');
      what.append(detail);
      line.append(what);
      if (item.status === 'complete') line.append(download(item, 'Download'));
      row.append(line);
      if (item.error) row.append(Object.assign(document.createElement('small'), { textContent: item.error }));
      if (item.captions_url) {
        const subs = document.createElement('a');
        subs.href = item.captions_url;
        subs.textContent = 'Subtitles (.srt)';
        row.append(subs);
      }
      const upscaled = item.upscaled_id && exportList.find((i) => i.id === item.upscaled_id);
      if (item.settings?.upscale || upscaled) {
        const up = document.createElement('div');
        up.className = 'export-line';
        const label = document.createElement('small');
        if (upscaled && upscaled.status === 'complete') {
          label.textContent = `AI upscaled ${item.settings?.upscale?.factor || ''}× · ${sizeText(upscaled)}`;
          up.append(label, download(upscaled, 'Download upscaled'));
        } else {
          label.textContent = item.upscale_error ? `AI upscale refused: ${item.upscale_error}`
            : upscaled ? `AI upscale: ${upscaled.status}${upscaled.error ? ' · ' + upscaled.error : ''}`
              : item.status === 'complete' ? 'AI upscale: starting…' : 'AI upscale starts after the export';
          up.append(label);
        }
        row.append(up);
      }
      list.append(row);
    }
  }

  function exportsBusy() {
    return exportList.some((i) => (i.kind === 'export' || i.export_of) && !['complete', 'failed', 'uncertain', 'waiting'].includes(i.status))
      || exportList.some((i) => i.kind === 'export' && i.settings?.upscale && i.status === 'complete' && !i.upscaled_id && !i.upscale_error);
  }

  async function refreshExportList() {
    const { status, body } = await getJson(`/api/projects/${encodeURIComponent(project)}/videos`).catch(() => ({ status: 0 }));
    if (status !== 200) return;
    exportList = (body.items || []).filter((i) => i.kind === 'export' || i.export_of);
    renderExportList();
    if (exportDialog.open && exportsBusy()) setTimeout(refreshExportList, EXPORT_POLL_MS);
  }

  $('export').addEventListener('click', () => {
    if (store.sequence) $('export-aspect').value = store.sequence.canvas.aspect_ratio;
    if (store.sequence) $('export-fit').value = store.sequence.canvas.fit;
    $('export-start').disabled = exportState.busy || !store.sequence || !store.sequence.primary.length;
    describeSize();
    describeUpscale();
    if (!exportDialog.open) exportDialog.showModal();
    checkUpscale();
    refreshExportList();
  });
  $('export-cancel').addEventListener('click', () => exportDialog.close());
  canvasControls.resolution.addEventListener('change', describeSize);
  for (const [mirror, control] of [[$('export-aspect'), canvasControls.aspect], [$('export-fit'), canvasControls.fit]]) {
    mirror.addEventListener('change', () => {
      control.value = mirror.value;
      control.dispatchEvent(new Event('change'));
    });
  }
  for (const id of ['export-quality', 'export-factor', 'export-mode', 'export-upscale']) {
    $(id).addEventListener('change', () => {
      rememberSettings();
      describeUpscale();
    });
  }

  $('export-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    exportState.busy = true;
    $('export-start').disabled = true;
    updateToolbar();
    $('export-status').textContent = 'Saving changes…';
    $('export-link').hidden = true;
    await store.idle(); // export what is on screen, not an older revision
    const settings = { quality: $('export-quality').value, subtitles: story.subtitles };
    if ($('export-upscale').checked) settings.upscale = { factor: Number($('export-factor').value), creativity: Number($('export-mode').value) };
    const response = await fetch(`/api/projects/${encodeURIComponent(project)}/exports`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settings),
    }).catch(() => null);
    let body = null;
    try {
      body = response ? await response.json() : null;
    } catch {
      body = null;
    }
    if (!response || response.status !== 200 || !body) {
      exportState.busy = false;
      $('export-start').disabled = false;
      const message = body && typeof body.detail === 'string' ? body.detail : 'The export could not start.';
      $('export-status').textContent = `Export refused: ${message}`;
      $('export-status').title = message;
      $('export-note').textContent = `Export refused: ${message}`;
      $('export-note').dataset.tone = 'error';
      setStatus(`Export refused: ${message}`, 'error');
      updateToolbar();
      return;
    }
    showExport(body);
    setStatus(`Exporting revision ${store.revision}…`);
    pollExport(body.id);
    $('export-note').removeAttribute('data-tone');
    $('export-note').textContent = settings.upscale ? 'Exporting. The AI upscale starts when it finishes; both appear below.' : 'Exporting. It appears below when ready.';
    refreshExportList();
  });

  // ---- status line ------------------------------------------------------------------------
  const statusLine = $('status');
  function setStatus(text, tone = '') {
    statusLine.textContent = text;
    statusLine.classList.toggle('is-error', tone === 'error');
    statusLine.classList.toggle('is-warning', tone === 'warning');
  }

  store.on('status', (s) => {
    if (s.kind === 'saving') setStatus(s.pending > 1 ? `Saving… (${s.pending} changes queued)` : 'Saving…');
    else if (s.kind === 'retrying') setStatus(`Connection trouble; retrying (attempt ${s.attempt + 1})…`, 'warning');
    else if (s.kind === 'saved') setStatus(s.pending ? `Saved (revision ${s.revision}); saving the next change…` : `Saved (revision ${s.revision})`);
    else if (s.kind === 'loaded') setStatus(`Opened revision ${s.revision}`);
    else if (s.kind === 'conflict') setStatus(s.message, 'warning');
    else if (s.kind === 'refused') setStatus(`Not applied: ${s.message}`, 'error');
    else if (s.kind === 'error') setStatus(s.message, 'error');
    else if (s.kind === 'idle' && s.message) setStatus(s.message);
    updateToolbar();
  });
  transport.on('waiting', () => setStatus('Playback paused: the next clip is still being prepared.', 'warning'));
  transport.on('playhead', () => {
    $('blade').disabled = !store.sequence || !bladeTarget(store.sequence, transport.playhead);
    // Fades through black are previewed with a veil over the picture.
    $('viewer-veil').style.opacity = store.sequence ? String(fadeLevel(store.sequence, transport.playhead)) : '0';
  });

  const story = createStory({
    project,
    row: $('tl-story'),
    bar: $('story-bar'),
    pop: $('story-pop'),
    getSequence: () => store.sequence,
    getProject: () => projectInfo.body.project,
    getItem: (id) => items.find((item) => item.id === id),
    getScale: () => timeline.scale,
    edit,
    openAi: (tool, id, preset) => ai.open(tool, id, preset),
    select,
  });

  // ---- scene markers: a list to jump between them ----------------------------------------
  const sceneJump = $('scene-jump');
  function renderSceneJump() {
    const list = store.sequence ? scenes(store.sequence) : [];
    sceneJump.hidden = !list.length;
    sceneJump.replaceChildren();
    const title = document.createElement('option');
    title.value = '';
    title.textContent = `Scenes (${list.length})`;
    sceneJump.append(title);
    list.forEach((scene, index) => {
      const option = document.createElement('option');
      option.value = String(scene.frame);
      option.textContent = `${index + 1}. ${scene.name}`;
      sceneJump.append(option);
    });
    sceneJump.value = '';
  }
  sceneJump.addEventListener('change', () => {
    if (sceneJump.value !== '') transport.seek(Number(sceneJump.value));
    sceneJump.value = '';
  });

  // ---- render -------------------------------------------------------------------------------
  let renderQueued = false;
  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      timeline.render();
      story.render();
      renderSceneJump();
      inspector.render();
      browser.render();
      viewer.refresh();
      updateToolbar();
    });
  }

  store.on('change', (state) => {
    media.setServerMedia(state.media);
    if (selectedClip && clipIndex(state.sequence, selectedClip) < 0) selectedClip = null;
    transport.setSequence(state.sequence);
    viewer.setCanvas(state.sequence.canvas);
    media.ensure(primaryMediaIds(state.sequence));
    scheduleRender();
  });

  // ---- right-click menu ----------------------------------------------------------------------
  const describeClip = (clip) => {
    const index = clipIndex(store.sequence, clip.id);
    const take = clip.takes[clip.active];
    const frames = take.source_out - take.source_in;
    return { name: labels.get(take.media_id)?.code ?? `Clip ${index + 1}`, detail: `Clip ${index + 1} · ${(frames * store.sequence.rate.den / store.sequence.rate.num).toFixed(1)}s` };
  };
  const ai = createAiTools({
    project,
    getSequence,
    getItem: (id) => items.find((item) => item.id === id) ?? null,
    describe: describeClip,
    loadVideos: () => loadVideos(),
    framesFor,
    edit,
    select,
    setStatus,
    newId,
  });
  // Character from frame: a person picked out of a frame joins the cast.
  const frameCharacter = createCharacterFromFrame({
    project,
    elements: {
      dialog: $('frame-character-dialog'),
      form: $('frame-character-form'),
      canvas: $('frame-character-canvas'),
      boxText: $('frame-character-box-text'),
      when: $('frame-character-when'),
      frameBox: $('frame-character-frame'),
      fields: $('frame-character-fields'),
      name: $('frame-character-name'),
      description: $('frame-character-description'),
      model: $('frame-character-model'),
      result: $('frame-character-result'),
      resultImg: $('frame-character-img'),
      cropImg: $('frame-character-crop'),
      sheetBox: $('frame-character-sheet'),
      sheetCaption: $('frame-character-sheet-caption'),
      note: $('frame-character-note'),
      cancel: $('frame-character-cancel'),
      submit: $('frame-character-submit'),
    },
    transport,
    media,
    getSequence,
    setStatus,
  });
  const clipMenu = createClipMenu({
    track: $('tl-track'),
    getClip: (id) => store.sequence.primary.find((clip) => clip.id === id) ?? null,
    describe: describeClip,
    select,
    actions: {
      blade,
      cycleTake,
      deleteClip,
      setMute: (id, mute) => edit([{ op: 'set_clip_mute', clip_id: id, mute }], mute ? 'Mute clip' : 'Unmute clip'),
      ai: (tool, id) => ai.open(tool, id),
      layer: (kind, id) => layers.open(kind, id),
      frameCharacter: (id) => frameCharacter.open(id),
      hasNext: (id) => clipIndex(store.sequence, id) < store.sequence.primary.length - 1,
    },
  });
  $('ai-tools').addEventListener('click', () => {
    if (selectedClip) clipMenu.openFor(selectedClip, $('ai-tools'));
  });
  $('new-clip').addEventListener('click', () => ai.open('new-clip', selectedClip));
  $('layer-tool').addEventListener('click', () => layers.open('relight', selectedClip));
  $('frame-character').addEventListener('click', () => frameCharacter.open());

  // ---- keys ---------------------------------------------------------------------------------
  installKeys(document, {
    toggle: () => transport.toggle(),
    shuttleBack: () => transport.shuttle(-1),
    shuttleStop: () => transport.shuttle(0),
    shuttleForward: () => transport.shuttle(1),
    stepBack: () => transport.step(-1),
    stepForward: () => transport.step(1),
    stepBack10: () => transport.step(-10),
    stepForward10: () => transport.step(10),
    previousScene: () => {
      const before = scenes(store.sequence).filter((scene) => scene.frame < transport.playhead).pop();
      transport.seek(before ? before.frame : 0);
    },
    nextScene: () => {
      const after = scenes(store.sequence).find((scene) => scene.frame > transport.playhead);
      if (after) transport.seek(after.frame);
    },
    previousCut: () => transport.seek(previousCut(store.sequence, transport.playhead)),
    nextCut: () => transport.seek(nextCut(store.sequence, transport.playhead)),
    home: () => transport.seek(0),
    end: () => transport.seek(lastFrame(store.sequence)),
    blade,
    deleteClip,
    undo,
    redo,
    cycleTake,
    toggleSkim,
    zoomIn: () => timeline.zoomIn(),
    zoomOut: () => timeline.zoomOut(),
    zoomFit: () => timeline.zoomFit(),
    help: () => toggleHelp(),
    markIn: () => layers.setMark('in'),
    markOut: () => layers.setMark('out'),
    escape: () => {
      toggleHelp(false);
      timeline.cancelGesture();
      layers.clearMark();
    },
  });

  createImport({
    project,
    button: $('import-video'),
    file: $('import-file'),
    getSequence: () => store.sequence,
    getSelected: () => selectedClip,
    getItem: (id) => items.find((item) => item.id === id),
    firstShotId: () => (projectInfo.body.project?.scenes || []).flatMap((scene) => scene.shots || [])[0]?.id || '',
    loadVideos: () => loadVideos(),
    framesFor,
    async insertAfter(after, mediaId, frames) {
      const primary = store.sequence.primary;
      const at = primary.findIndex((clip) => clip.id === after);
      const clip = newClip(newId(), mediaId, frames);
      const outcome = await edit([{ op: 'insert_clip', index: at < 0 ? primary.length : at + 1, clip }], 'Import video');
      if (outcome.ok) select(clip.id);
      return outcome.ok;
    },
    setStatus,
  });

  // ---- load -----------------------------------------------------------------------------------
  async function loadVideos() {
    const { status, body } = await getJson(`/api/projects/${encodeURIComponent(project)}/videos`).catch(() => ({ status: 0 }));
    if (status !== 200) {
      browser.setItems([], 'Could not load this film’s videos.');
      return;
    }
    const all = body.items || [];
    items = all.filter((i) => i.kind === 'video' && i.status === 'complete');
    // AI edit layers live on the timeline over their shot, not in Media, and don't count as versions of it.
    const pictures = items.filter((i) => !i.layer && !i.export_of);
    labels = buildLabels(projectInfo.body.project, pictures);
    media.setItems(items);
    browser.setItems(pictures, 'This film has no finished videos yet. Generate or upload clips in the studio, then come back.');
    const lastExport = all.filter((i) => i.kind === 'export').sort((a, b) => (b.created || 0) - (a.created || 0))[0];
    if (lastExport) {
      showExport(lastExport);
      if (!['complete', 'failed', 'uncertain'].includes(lastExport.status)) pollExport(lastExport.id);
    }
  }

  await Promise.all([loadVideos(), sound.load()]);
  const opened = await store.load();
  if (!opened.ok) {
    setStatus(`Could not open the edit: ${opened.message}`, 'error');
    return;
  }
  timeline.zoomFit();
  const first = clipAt(store.sequence, 0);
  if (first) select(first.clip.id);
  ai.restore();
  layers.restore();
  scheduleRender();
}

const project = new URLSearchParams(location.search).get('project');
if (project) startEditor(project);
else showLanding();
