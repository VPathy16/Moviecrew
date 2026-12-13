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
  previousCut,
  primaryMediaIds,
} from './model.js';
import { createStore } from './store.js';
import { createTransport, createVideoPlayer } from './transport.js';
import { buildLabels, createMediaService } from './media.js';
import { createViewer } from './viewer.js';
import { createTimeline } from './timeline.js';
import { createBrowser } from './browser.js';
import { createInspector } from './inspector.js';
import { installKeys, renderHelp } from './keys.js';
import { connectCommands, findLaneClip, laneMediaIds } from './lanes.js';
import { createLaneAudio } from './lane-audio.js';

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
  let items = []; // finished videos and sound files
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
      lanes: $('tl-lanes'),
      heads: $('tl-heads'),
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
    makeId: newId,
    onDropMedia: (drop) => dropMedia(drop),
  });

  const laneAudio = createLaneAudio({ transport, media, getSequence });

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
      setStatus('The length of that clip is not known yet; try again in a moment.', 'error');
      return null;
    }
    return frames;
  }

  async function connect(mediaId, start = transport.playhead, laneId = null) {
    const frames = framesFor(mediaId);
    if (!frames) return;
    const plan = connectCommands(store.sequence, { mediaId, frames, start, laneId, kind: 'music', makeId: newId });
    const outcome = await edit(plan.commands, 'Connect sound');
    if (outcome.ok) select(plan.clipId);
  }

  async function insertAt(mediaId, index) {
    const frames = framesFor(mediaId);
    if (!frames) return;
    const clip = newClip(newId(), mediaId, frames);
    const outcome = await edit([{ op: 'insert_clip', index, clip }], 'Insert clip');
    if (outcome.ok) select(clip.id);
  }

  function dropMedia({ mediaId, kind, zone, boundary, laneId, frame }) {
    if (kind === 'video' && zone === 'primary') insertAt(mediaId, boundary);
    else if (kind === 'audio') connect(mediaId, frame, laneId);
  }

  async function importSound(file) {
    setStatus(`Importing ${file.name}…`);
    const url = `/api/projects/${encodeURIComponent(project)}/audio?name=${encodeURIComponent(file.name.replace(/\.[^.]+$/, ''))}`;
    const response = await fetch(url, { method: 'POST', body: file, headers: { 'Content-Type': file.type || 'application/octet-stream' } }).catch(() => null);
    let body = null;
    try {
      body = response ? await response.json() : null;
    } catch {
      body = null;
    }
    if (!response || response.status !== 200 || !body) {
      const message = body && typeof body.detail === 'string' ? body.detail : 'Could not reach the server.';
      setStatus(`${file.name} was not imported: ${message}`, 'error');
      return null;
    }
    await loadMedia();
    setStatus(`Imported ${body.name || file.name}. Press Q to connect it at the playhead.`);
    return body;
  }

  async function appendMedia(mediaId) {
    const frames = framesFor(mediaId);
    if (!frames) return;
    const clip = newClip(newId(), mediaId, frames);
    const outcome = await edit([{ op: 'insert_clip', index: store.sequence.primary.length, clip }], 'Append clip');
    if (outcome.ok) select(clip.id);
  }
  async function insertMedia(mediaId) {
    const frames = framesFor(mediaId);
    if (!frames) return;
    const clip = newClip(newId(), mediaId, frames);
    const point = insertionPoint(store.sequence, transport.playhead);
    const commands = [];
    if (point.split) commands.push({ op: 'split_clip', clip_id: point.split.clip_id, frame: point.split.frame, new_id: newId() });
    commands.push({ op: 'insert_clip', index: point.index, clip });
    const outcome = await edit(commands, 'Insert clip');
    if (outcome.ok) select(clip.id);
  }

  const browser = createBrowser({
    elements: {
      list: $('browser-list'),
      empty: $('browser-empty'),
      append: $('append'),
      insert: $('insert'),
      connect: $('connect'),
      addTake: $('add-take'),
      tabs: [...document.querySelectorAll('.browser-tab')],
      search: $('browser-search'),
      importInput: $('import-sound-file'),
      importButton: $('import-sound'),
    },
    media,
    labels: getLabels,
    canAddTake: () => Boolean(selectedClip) && clipIndex(store.sequence, selectedClip) >= 0,
    actions: {
      connect: (mediaId) => connect(mediaId),
      importSound,
      append: (mediaId) => appendMedia(mediaId),
      insert: (mediaId) => insertMedia(mediaId),
      async addTake(mediaId) {
        if (!selectedClip || clipIndex(store.sequence, selectedClip) < 0) return;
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
    $('delete').disabled = !selectedClip;
    $('snap').setAttribute('aria-pressed', timeline.snapping ? 'true' : 'false');
    $('blade').disabled = !sequence || !bladeTarget(sequence, transport.playhead);
    $('export').disabled = !sequence || !sequence.primary.length || exportState.busy;
    if (sequence) {
      canvasControls.aspect.value = sequence.canvas.aspect_ratio;
      canvasControls.fit.value = sequence.canvas.fit;
      canvasControls.resolution.value = sequence.canvas.resolution;
    }
    browser.updateButtons();
    const info = $('selection-info');
    const laneCount = sequence ? sequence.lanes.reduce((n, lane) => n + lane.clips.length, 0) : 0;
    const sound = laneCount ? ` · ${laneCount} sound clip${laneCount === 1 ? '' : 's'}` : '';
    if (sequence && selectedClip) {
      const index = clipIndex(sequence, selectedClip);
      const lane = index < 0 ? findLaneClip(sequence, selectedClip) : null;
      info.textContent = index >= 0 ? `Clip ${index + 1} of ${sequence.primary.length} selected` : lane ? `Sound clip in ${lane.lane.name} selected` : '';
    } else {
      info.textContent = sequence ? `${sequence.primary.length} clip${sequence.primary.length === 1 ? '' : 's'}${sound}` : '';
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
    const sequence = store.sequence;
    if (selectedClip && findLaneClip(sequence, selectedClip)) {
      const outcome = await edit([{ op: 'remove_lane_clip', lane_clip_id: selectedClip }], 'Delete connected clip');
      if (outcome.ok) select(null);
      return;
    }
    if (!selectedClip || clipIndex(sequence, selectedClip) < 0) return;
    const index = clipIndex(sequence, selectedClip);
    const outcome = await edit([{ op: 'remove_clip', clip_id: selectedClip }], 'Delete clip');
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
      setStatus('Select a storyline clip first; Y switches its take.', 'warning');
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
  function toggleSnap() {
    timeline.setSnapping(!timeline.snapping);
    setStatus(timeline.snapping ? 'Snapping on' : 'Snapping off');
    updateToolbar();
  }
  function browserAction(kind, action) {
    const id = browser.selectedOf(kind);
    if (!id) {
      browser.showKind(kind);
      setStatus(kind === 'audio' ? 'Choose a sound in Media first (Sound tab), or import one.' : 'Choose a video in Media first.', 'warning');
      return;
    }
    action(id);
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
  $('snap').addEventListener('click', toggleSnap);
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
      if (item.status === 'complete') setStatus('Export finished. Use Download to save the film.');
    }, EXPORT_POLL_MS);
  }

  $('export').addEventListener('click', async () => {
    exportState.busy = true;
    updateToolbar();
    $('export-status').textContent = 'Saving changes…';
    $('export-link').hidden = true;
    await store.idle(); // export what is on screen, not an older revision
    const response = await fetch(`/api/projects/${encodeURIComponent(project)}/exports`, { method: 'POST' }).catch(() => null);
    let body = null;
    try {
      body = response ? await response.json() : null;
    } catch {
      body = null;
    }
    if (!response || response.status !== 200 || !body) {
      exportState.busy = false;
      const message = body && typeof body.detail === 'string' ? body.detail : 'The export could not start.';
      $('export-status').textContent = `Export refused: ${message}`;
      $('export-status').title = message;
      setStatus(`Export refused: ${message}`, 'error');
      updateToolbar();
      return;
    }
    showExport(body);
    setStatus(`Exporting revision ${store.revision}…`);
    pollExport(body.id);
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
  });

  // ---- render -------------------------------------------------------------------------------
  let renderQueued = false;
  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      timeline.render();
      inspector.render();
      browser.render();
      viewer.refresh();
      updateToolbar();
    });
  }

  store.on('change', (state) => {
    media.setServerMedia(state.media);
    if (selectedClip && clipIndex(state.sequence, selectedClip) < 0 && !findLaneClip(state.sequence, selectedClip)) selectedClip = null;
    transport.setSequence(state.sequence);
    viewer.setCanvas(state.sequence.canvas);
    media.ensure(primaryMediaIds(state.sequence));
    for (const id of laneMediaIds(state.sequence)) media.waveform(id);
    scheduleRender();
    if (transport.playing) laneAudio.sync();
  });

  // ---- keys ---------------------------------------------------------------------------------
  const handlers = {
    toggle: () => transport.toggle(),
    shuttleBack: () => transport.shuttle(-1),
    shuttleStop: () => transport.shuttle(0),
    shuttleForward: () => transport.shuttle(1),
    stepBack: () => transport.step(-1),
    stepForward: () => transport.step(1),
    stepBack10: () => transport.step(-10),
    stepForward10: () => transport.step(10),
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
    escape: () => {
      toggleHelp(false);
      timeline.cancelGesture();
    },
    connect: () => browserAction('audio', (id) => connect(id)),
    insert: () => browserAction('video', (id) => insertMedia(id)),
    append: () => browserAction('video', (id) => appendMedia(id)),
    toggleSnap,
    search: () => browser.focusSearch(),
    play: () => transport.play(),
    pause: () => transport.pause(),
  };
  installKeys(document, handlers);

  // The desktop app's menus call this: window.movieCrew.command('blade').
  window.movieCrew = {
    command(name) {
      const handler = handlers[name];
      if (!handler) return false;
      handler();
      return true;
    },
    commands: () => Object.keys(handlers),
    /** Lane clips whose sound is playing now. */
    get sounding() {
      return laneAudio.sounding;
    },
  };

  // ---- load -----------------------------------------------------------------------------------
  async function loadMedia() {
    const base = `/api/projects/${encodeURIComponent(project)}`;
    const [videos, sounds] = await Promise.all([
      getJson(`${base}/videos`).catch(() => ({ status: 0 })),
      getJson(`${base}/audio`).catch(() => ({ status: 0 })),
    ]);
    if (videos.status !== 200) {
      browser.setItems([], 'Could not load this film’s videos.');
      return;
    }
    const all = videos.body.items || [];
    const audio = sounds.status === 200 ? (sounds.body.items || []).filter((i) => i.status === 'complete') : [];
    items = [...all.filter((i) => i.kind === 'video' && i.status === 'complete'), ...audio];
    labels = buildLabels(projectInfo.body.project, items);
    media.setItems(items);
    for (const item of audio) media.waveform(item.id);
    browser.setItems(items, 'This film has no finished videos yet. Generate or upload clips in the studio, then come back.');
    const lastExport = all.filter((i) => i.kind === 'export').sort((a, b) => (b.created || 0) - (a.created || 0))[0];
    if (lastExport) {
      showExport(lastExport);
      if (!['complete', 'failed', 'uncertain'].includes(lastExport.status)) pollExport(lastExport.id);
    }
  }

  await loadMedia();
  const opened = await store.load();
  if (!opened.ok) {
    setStatus(`Could not open the edit: ${opened.message}`, 'error');
    return;
  }
  timeline.zoomFit();
  const first = clipAt(store.sequence, 0);
  if (first) select(first.clip.id);
  scheduleRender();
}

const project = new URLSearchParams(location.search).get('project');
if (project) startEditor(project);
else showLanding();
