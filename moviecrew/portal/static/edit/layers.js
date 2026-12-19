// AI edit layers in the editor: mark a range in a shot (I and O, or the
// dialog's fields), choose Relight or Edit with a prompt, and the result
// arrives as a clip in a video lane over exactly that range. Layers can be
// hidden, trimmed shorter, given dissolves, redone or removed; the shot
// under them never changes. The viewer shows the top visible layer over the
// picture, and the export composites them the same way.
//
// Data shapes and placement rules are in layer-model.js; the server side is
// portal/film_layers.py.

import { formatTimecode, framesToSeconds, secondsToFrames, frameToMediaTime, proxyFrameCount, layout, clipAt } from './model.js';
import { DEFAULT_DISSOLVE, layerOpacity, layersOfShotCommands, placedLayers, placeLayerCommands, priceFor, rangeInShot, sourceRange, topLayerAt, videoLanes } from './layer-model.js';

const POLL_MS = 3000;
const DRAG_THRESHOLD_PX = 4;
const DRIFT_S = 0.12;
const STOPPED = ['failed', 'uncertain', 'waiting'];

const KINDS = {
  relight: {
    title: 'Relight', icon: 'i-relight', working: 'Relighting',
    intro: 'Choose a look, or set the lights yourself. Only the lighting changes; the layer covers just this range.',
    promptLabel: 'Anything else about the look (optional)', placeholder: 'For example: late afternoon, dusty air, warm bounce off the floor',
  },
  prompt_edit: {
    title: 'Edit with a prompt', icon: 'i-wand', working: 'Editing',
    intro: 'Describe one change. Everything else in the shot should stay as it is; the layer covers just this range.',
    promptLabel: 'The change to make', placeholder: 'For example: make it snow outside the window',
  },
};

// Lighting looks. Direction: az is degrees around the subject seen from the
// camera (negative frame left, positive frame right, ±180 behind); el is
// degrees above eye level.
export const LOOKS = [
  { id: 'golden', name: 'Golden hour', lights: [{ color: '#ffb05a', az: -65, el: 10, brightness: 85, softness: 55 }] },
  { id: 'overcast', name: 'Overcast', lights: [{ color: '#e8eef5', az: 0, el: 45, brightness: 60, softness: 95 }] },
  { id: 'moon', name: 'Moonlight', lights: [{ color: '#8aaeff', az: 140, el: 45, brightness: 65, softness: 30 }, { color: '#3a4a80', az: -30, el: 20, brightness: 20, softness: 80 }] },
  { id: 'studio', name: 'Studio portrait', lights: [{ color: '#ffffff', az: -40, el: 30, brightness: 80, softness: 50 }, { color: '#ffffff', az: 150, el: 25, brightness: 60, softness: 20 }] },
  { id: 'neon', name: 'Neon night', lights: [{ color: '#ff2e9a', az: -85, el: 5, brightness: 85, softness: 35 }, { color: '#22d3ff', az: 85, el: 5, brightness: 85, softness: 35 }] },
  { id: 'candle', name: 'Candlelight', lights: [{ color: '#ff8a3a', az: 20, el: -15, brightness: 70, softness: 60 }] },
  { id: 'noir', name: 'Noir', lights: [{ color: '#f2f2f2', az: -95, el: 20, brightness: 95, softness: 5 }] },
  { id: 'sunset-rim', name: 'Sunset rim', lights: [{ color: '#ff7a45', az: 165, el: 12, brightness: 95, softness: 20 }, { color: '#7fa8ff', az: -20, el: 10, brightness: 30, softness: 80 }] },
];
const MAX_LIGHTS = 3;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// An icon from the page's sprite. The SVG namespace is read from the sprite
// itself, so this file names no URL.
function icon(id) {
  const ns = document.querySelector('svg').namespaceURI;
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', `#${id}`);
  svg.append(use);
  return svg;
}

const money = (usd) => (usd < 0.01 ? 'under a cent' : `$${usd.toFixed(2)}`);

export function layerName(item) {
  const layer = item?.layer;
  if (!layer) return 'AI layer';
  const detail = layer.preset || (layer.prompt ? layer.prompt.slice(0, 48) + (layer.prompt.length > 48 ? '…' : '') : '');
  return detail ? `${layer.label} · ${detail}` : layer.label;
}

export function createLayers({ project, elements, transport, media, getScale, getSequence, getItem, labelFor, edit, setStatus, newId, loadVideos, onSelect, onChange }) {
  const base = `/api/projects/${encodeURIComponent(project)}`;
  const storeKey = `moviecrew-layers:${project}`;
  const { rows, content, band, bandLabel, player, badge, inspector } = elements;
  const d = elements.dialog;
  const nodes = new Map(); // lane clip id or job id -> element
  let selected = null;
  let mark = { in: null, out: null };
  let drag = null;
  let options = null;
  let jobs = [];
  let pollTimer = null;
  let current = null; // the dialog's state: {kind, range, replaces}
  let lights = [];
  let look = null;
  let area = null; // {x, y, w, h} as fractions of the frame, or null for the whole frame
  let still = null; // the range's first frame, drawn under the area
  let areaDrag = null;

  const rate = () => getSequence()?.rate ?? { num: 24, den: 1 };
  const seconds = (frames) => framesToSeconds(frames, rate());

  async function call(path, body) {
    const response = await fetch(base + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok) {
      const detail = data && (typeof data.detail === 'string' ? data.detail : Array.isArray(data.detail) ? data.detail[0]?.msg : data.error);
      throw new Error(detail || 'The server could not do that. Try again.');
    }
    return data;
  }

  // ---- range marks (I and O) -------------------------------------------------------

  function markRange() {
    const sequence = getSequence();
    if (!sequence || mark.in === null) return null;
    const shot = layout(sequence).find((item) => mark.in >= item.start && mark.in < item.end);
    if (!shot) return null;
    const out = mark.out !== null && mark.out > mark.in ? mark.out : shot.end;
    return rangeInShot(sequence, mark.in, out);
  }

  function setMark(which) {
    const sequence = getSequence();
    if (!sequence || !sequence.primary.length) return;
    const at = transport.playhead;
    if (which === 'in') {
      mark.in = at;
      if (mark.out !== null && mark.out <= at) mark.out = null;
    } else {
      // The out mark is the last frame kept, so a range always holds the frame under the playhead.
      mark.out = at + 1;
      if (mark.in === null || mark.in >= mark.out) {
        const shot = clipAt(sequence, at);
        mark.in = shot ? Math.max(shot.start, at - secondsToFrames(3, rate())) : at;
      }
    }
    const range = markRange();
    renderBand();
    if (range) setStatus(`Range marked: ${seconds(range.length).toFixed(2)} s of this shot. Choose “Edit a range” to relight or change it.`);
  }

  function clearMark() {
    if (mark.in === null && mark.out === null) return false;
    mark = { in: null, out: null };
    renderBand();
    return true;
  }

  function renderBand(range = current?.range ?? markRange()) {
    if (!range) {
      band.hidden = true;
      return;
    }
    const scale = getScale();
    band.hidden = false;
    band.style.left = `${range.start * scale}px`;
    band.style.width = `${Math.max(2, range.length * scale)}px`;
    bandLabel.textContent = `${seconds(range.length).toFixed(2)} s`;
  }

  // ---- the timeline rows -------------------------------------------------------------

  function laneRow(laneId, name) {
    let row = rows.querySelector(`[data-lane-id="${CSS.escape(laneId)}"]`);
    if (!row) {
      row = el('div', 'tl-layer-row');
      row.dataset.laneId = laneId;
      row.setAttribute('role', 'listbox');
      const label = el('span', 'tl-lane-name');
      label.append(icon('i-layers'));
      row.append(label);
    }
    row.setAttribute('aria-label', name);
    row.querySelector('.tl-lane-name').title = name;
    return row;
  }

  function place(node, start, length) {
    const scale = getScale();
    node.style.left = `${start * scale}px`;
    node.style.width = `${Math.max(6, length * scale)}px`;
  }

  function layerNode(key) {
    let node = nodes.get(key);
    if (node) return node;
    node = el('div', 'layer-clip');
    node.dataset.layerKey = key;
    node.append(el('span', 'layer-icon'), el('span', 'layer-name'));
    nodes.set(key, node);
    return node;
  }

  function staleReason(entry, sequence = getSequence()) {
    const item = getItem(entry.clip.media_id);
    if (!entry.clip.anchor_id) return 'Its shot was removed. It now stays at a fixed time in the film.';
    const shot = sequence.primary.find((clip) => clip.id === entry.clip.anchor_id);
    if (shot && item?.source_id && shot.takes[shot.active]?.media_id !== item.source_id) {
      return 'Made from another take of this shot. Redo it to match the take in use.';
    }
    return '';
  }

  function render() {
    const sequence = getSequence();
    if (!sequence) return;
    const lanes = videoLanes(sequence);
    const placed = placedLayers(sequence);
    const pending = jobs.filter((job) => job.status !== 'placed');
    const wanted = [];
    if (pending.length) wanted.push(laneRow('pending', 'AI edits being made'));
    // The top lane is drawn first, like a stack seen from above.
    for (const lane of [...lanes].reverse()) wanted.push(laneRow(lane.id, `AI layers: ${lane.name}`));
    rows.replaceChildren(...wanted);
    content.style.setProperty('--layers-h', wanted.length ? `calc(${wanted.length} * (var(--layer-h) + 5px) + 4px)` : '0px');

    const seen = new Set();
    for (const entry of placed) {
      const { clip, lane, start, length } = entry;
      seen.add(clip.id);
      const node = layerNode(clip.id);
      if (!node.querySelector('.layer-handle')) {
        const handleIn = el('div', 'layer-handle in');
        handleIn.dataset.edge = 'in';
        const handleOut = el('div', 'layer-handle out');
        handleOut.dataset.edge = 'out';
        node.append(handleIn, handleOut);
        node.tabIndex = 0;
        node.setAttribute('role', 'option');
        node.addEventListener('pointerdown', onPointerDown);
        node.addEventListener('focus', () => select(node.dataset.layerKey));
        node.addEventListener('keydown', (event) => {
          if (event.key === 'Delete' || event.key === 'Backspace') {
            event.preventDefault();
            event.stopPropagation();
            deleteSelected();
          }
        });
      }
      const row = rows.querySelector(`[data-lane-id="${CSS.escape(lane.id)}"]`);
      if (node.parentElement !== row) row.append(node);
      if (!drag || drag.id !== clip.id) place(node, start, length);
      const item = getItem(clip.media_id);
      const name = layerName(item);
      node.querySelector('.layer-icon').replaceChildren(icon(item?.layer?.operation === 'prompt_edit' ? 'i-wand' : 'i-relight'));
      node.querySelector('.layer-name').textContent = name;
      const scale = getScale();
      node.style.setProperty('--fade-in', `${clip.fade_in * scale}px`);
      node.style.setProperty('--fade-out', `${clip.fade_out * scale}px`);
      const stale = staleReason(entry, sequence);
      node.classList.toggle('is-selected', clip.id === selected);
      node.classList.toggle('is-hidden', clip.mute);
      node.classList.toggle('is-stale', Boolean(stale));
      node.title = stale ? `${name}. ${stale}` : name;
      node.setAttribute('aria-selected', clip.id === selected ? 'true' : 'false');
      node.setAttribute('aria-label', `${name}, ${seconds(length).toFixed(1)} seconds from ${formatTimecode(start, sequence.rate)}${clip.mute ? ', hidden' : ''}${stale ? ', made from another take' : ''}`);
    }

    const pendingRow = rows.querySelector('[data-lane-id="pending"]');
    const starts = new Map(layout(sequence).map((item) => [item.id, item.start]));
    for (const job of pending) {
      seen.add(job.id);
      const node = layerNode(job.id);
      node.classList.add('is-pending');
      node.classList.toggle('is-failed', job.status === 'failed');
      if (node.parentElement !== pendingRow) pendingRow.append(node);
      const shotStart = starts.get(job.shotId);
      if (shotStart === undefined) {
        node.hidden = true;
        continue;
      }
      node.hidden = false;
      place(node, shotStart + job.offset, job.length);
      const spec = KINDS[job.kind];
      node.querySelector('.layer-icon').replaceChildren(icon(spec.icon));
      const text = job.status === 'working' ? `${spec.working}…` : job.status === 'failed' ? `${spec.title} did not finish` : `${spec.title} ready`;
      node.querySelector('.layer-name').textContent = text;
      node.title = job.status === 'failed' ? `${job.error || 'The edit did not finish.'} Click to dismiss.` : `${spec.title}: ${job.detail || ''}`;
      node.onclick = job.status === 'failed' ? () => dropJob(job.id) : null;
      if (job.status === 'waiting' && job.error) node.title = `${job.error} Click to resume.`;
      if (job.status === 'waiting') node.onclick = () => resume(job);
    }

    for (const [key, node] of nodes) {
      if (seen.has(key)) continue;
      node.remove();
      nodes.delete(key);
    }
    if (selected && !placed.some((entry) => entry.clip.id === selected)) selected = null;
    media.ensure(placed.map((entry) => entry.clip.media_id));
    renderBand();
    renderInspector();
    onChange();
    sync();
  }

  function select(id) {
    if (selected === id) return;
    selected = id;
    if (id) onSelect();
    for (const [key, node] of nodes) {
      node.classList.toggle('is-selected', key === id);
      if (!node.classList.contains('is-pending')) node.setAttribute('aria-selected', key === id ? 'true' : 'false');
    }
    renderInspector();
    onChange();
  }

  // ---- trimming a layer shorter from either end ----------------------------------------

  const find = (id) => placedLayers(getSequence()).find((entry) => entry.clip.id === id) ?? null;

  function mediaFrames(mediaId, fallback) {
    const known = media.frames(mediaId);
    if (known) return known;
    const item = getItem(mediaId);
    return item?.duration_s ? proxyFrameCount(item.duration_s, rate()) : fallback;
  }

  function onPointerDown(event) {
    if (event.button !== 0) return;
    const node = event.currentTarget;
    const entry = find(node.dataset.layerKey);
    if (!entry) return;
    select(entry.clip.id);
    const edge = event.target.dataset.edge;
    if (!edge) return; // layers stay over the range they were made for: only their ends move
    drag = {
      id: entry.clip.id, node, edge, x: event.clientX, moved: false, start: entry.start, offset: entry.clip.offset,
      sourceIn: entry.clip.source_in, sourceOut: entry.clip.source_out, mediaFrames: mediaFrames(entry.clip.media_id, entry.clip.source_out), next: null,
    };
    node.setPointerCapture(event.pointerId);
    node.addEventListener('pointermove', onPointerMove);
    node.addEventListener('pointerup', onPointerUp);
    node.addEventListener('pointercancel', onPointerUp);
  }

  function onPointerMove(event) {
    if (!drag) return;
    const dx = event.clientX - drag.x;
    if (!drag.moved && Math.abs(dx) < DRAG_THRESHOLD_PX) return;
    drag.moved = true;
    const by = Math.round(dx / getScale());
    let { start, offset, sourceIn, sourceOut } = drag;
    if (drag.edge === 'in') {
      const shift = Math.min(Math.max(by, -drag.sourceIn, -drag.offset), drag.sourceOut - drag.sourceIn - 1);
      start += shift;
      offset += shift;
      sourceIn += shift;
    } else {
      sourceOut = Math.min(Math.max(drag.sourceOut + by, drag.sourceIn + 1), drag.mediaFrames);
    }
    drag.next = { start, offset, sourceIn, sourceOut };
    drag.node.classList.add('is-dragging');
    place(drag.node, start, sourceOut - sourceIn);
  }

  async function onPointerUp(event) {
    if (!drag) return;
    const done = drag;
    drag = null;
    done.node.classList.remove('is-dragging');
    done.node.removeEventListener('pointermove', onPointerMove);
    done.node.removeEventListener('pointerup', onPointerUp);
    done.node.removeEventListener('pointercancel', onPointerUp);
    const next = done.next;
    if (event.type === 'pointercancel' || !done.moved || !next) {
      render();
      return;
    }
    const entry = find(done.id);
    if (!entry) return;
    const trim = { op: 'trim_lane_clip', lane_clip_id: done.id, source_in: next.sourceIn, source_out: next.sourceOut };
    let commands = [trim];
    if (done.edge === 'in') {
      const move = { op: 'move_lane_clip', lane_clip_id: done.id, anchor_id: entry.clip.anchor_id, offset: next.offset };
      commands = next.start < done.start ? [move, trim] : [trim, move];
    }
    // Dissolves can't be longer than the layer.
    const length = next.sourceOut - next.sourceIn;
    const fadeIn = Math.min(entry.clip.fade_in, Math.floor(length / 2));
    const fadeOut = Math.min(entry.clip.fade_out, Math.floor(length / 2));
    if (fadeIn !== entry.clip.fade_in || fadeOut !== entry.clip.fade_out) {
      commands.unshift({ op: 'set_lane_clip_fades', lane_clip_id: done.id, fade_in: fadeIn, fade_out: fadeOut });
    }
    const outcome = await edit(commands, 'Trim layer');
    if (!outcome.ok) render();
  }

  // ---- inspector ---------------------------------------------------------------------------

  function renderInspector() {
    const entry = selected ? find(selected) : null;
    inspector.hidden = !entry;
    inspector.replaceChildren();
    if (!entry) return;
    const sequence = getSequence();
    const { clip, start, length } = entry;
    const item = getItem(clip.media_id);
    const layer = item?.layer;
    inspector.append(el('h3', '', layerName(item)));
    const stale = staleReason(entry, sequence);
    if (stale) inspector.append(el('p', 'layer-warning', stale));
    const facts = el('dl', 'facts');
    const fact = (label, value) => facts.append(el('dt', '', label), el('dd', '', value));
    fact('Kind', KINDS[layer?.operation]?.title ?? 'AI layer');
    fact('Model', item?.model_name ?? item?.model ?? '—');
    if (item?.cost != null) fact('Cost', money(item.cost));
    else if (item?.estimate_usd) fact('Cost', `about ${money(item.estimate_usd)}`);
    else if (item?.area_of) fact('Cost', 'Free (a new area for an earlier edit)');
    fact('Starts', formatTimecode(start, sequence.rate));
    fact('Length', `${seconds(length).toFixed(2)} s`);
    const shot = clip.anchor_id ? sequence.primary.findIndex((entryClip) => entryClip.id === clip.anchor_id) : -1;
    fact('Over', shot >= 0 ? (labelFor(sequence.primary[shot]) ?? `Clip ${shot + 1}`) : 'A fixed time in the film');
    inspector.append(facts);
    fact('Area', layer?.area ? `${Math.round(layer.area.w * 100)}% × ${Math.round(layer.area.h * 100)}% of the frame` : 'Whole frame');
    if (layer?.prompt) inspector.append(el('p', 'layer-prompt', `“${layer.prompt}”`));

    const show = el('label', 'check');
    const showBox = el('input');
    showBox.type = 'checkbox';
    showBox.checked = !clip.mute;
    showBox.addEventListener('change', () => edit([{ op: 'set_lane_clip_mute', lane_clip_id: clip.id, mute: !showBox.checked }], showBox.checked ? 'Show layer' : 'Hide layer'));
    show.append(showBox, ' Show this layer');
    inspector.append(show);

    inspector.append(el('h4', '', 'Dissolve'));
    const fades = el('div', 'sound-fades');
    const fadeField = (label, frames) => {
      const wrap = el('label', '', label);
      const input = el('input');
      input.type = 'number';
      input.min = 0;
      input.step = 0.05;
      input.value = seconds(frames).toFixed(2);
      wrap.append(input, ' s');
      fades.append(wrap);
      return input;
    };
    const fadeIn = fadeField('In ', clip.fade_in);
    const fadeOut = fadeField('Out ', clip.fade_out);
    const half = Math.floor(length / 2);
    const sendFades = () => edit([{
      op: 'set_lane_clip_fades', lane_clip_id: clip.id,
      fade_in: Math.min(half, secondsToFrames(Math.max(0, Number(fadeIn.value) || 0), sequence.rate)),
      fade_out: Math.min(half, secondsToFrames(Math.max(0, Number(fadeOut.value) || 0), sequence.rate)),
    }], 'Change dissolve');
    fadeIn.addEventListener('change', sendFades);
    fadeOut.addEventListener('change', sendFades);
    inspector.append(fades);

    const actions = el('div', 'sound-actions');
    const redo = el('button', '', 'Redo this edit');
    redo.type = 'button';
    redo.title = 'Make it again over the same range, with the same or new settings. Paid again unless you choose Offline preview.';
    redo.disabled = !clip.anchor_id || !layer;
    redo.addEventListener('click', () => openRedo(entry, item));
    const reArea = el('button', '', layer?.area ? 'Change the area' : 'Limit to an area');
    reArea.type = 'button';
    reArea.title = 'Blend this edit into a different part of the frame. Free: the model is not asked again.';
    reArea.disabled = !clip.anchor_id || !layer;
    reArea.addEventListener('click', () => openArea(entry, item));
    const look = el('button', '', 'Go to its start');
    look.type = 'button';
    look.addEventListener('click', () => transport.seek(start));
    const remove = el('button', 'danger', 'Remove the layer');
    remove.type = 'button';
    remove.addEventListener('click', deleteSelected);
    actions.append(look, reArea, redo, remove);
    inspector.append(actions);
  }

  async function deleteSelected() {
    if (!selected) return false;
    await edit([{ op: 'remove_lane_clip', lane_clip_id: selected }], 'Remove layer');
    return true;
  }

  // ---- the viewer: the top visible layer over the picture -------------------------------------

  let shownLayer = null;
  function sync() {
    const sequence = getSequence();
    if (!sequence) return;
    const frame = transport.previewFrame ?? transport.playhead;
    const entry = topLayerAt(sequence, frame);
    const url = entry ? media.resolveSource(entry.clip.media_id) : null;
    if (!entry || !url) {
      if (!player.paused) player.pause();
      player.classList.remove('is-visible');
      player.style.opacity = '';
      badge.hidden = true;
      shownLayer = null;
      return;
    }
    if (player.dataset.url !== url) {
      player.dataset.url = url;
      player.src = url;
    }
    const wanted = frameToMediaTime(entry.clip.source_in + (frame - entry.start), sequence.rate);
    const playing = transport.speed === 1 && transport.previewFrame === null;
    if (playing) {
      if (player.paused || shownLayer !== entry.clip.id) {
        player.currentTime = wanted;
        player.play().catch(() => {});
      } else if (Math.abs(player.currentTime - wanted) > DRIFT_S) {
        player.currentTime = wanted;
      }
    } else {
      if (!player.paused) player.pause();
      if (Math.abs(player.currentTime - wanted) > 0.01) player.currentTime = wanted;
    }
    shownLayer = entry.clip.id;
    player.classList.add('is-visible');
    player.style.opacity = String(layerOpacity(entry, frame));
    badge.hidden = false;
    badge.textContent = layerName(getItem(entry.clip.media_id));
  }
  transport.on('state', sync);
  transport.on('playhead', sync);
  transport.on('display', sync);

  // ---- the dialog -------------------------------------------------------------------------

  async function loadOptions() {
    if (options) return options;
    options = await call('/layer-options');
    return options;
  }

  function chosenModel() {
    return options?.models.find((model) => model.id === d.model.value) ?? null;
  }

  function kind() {
    return d.form.querySelector('input[name="layer-kind"]:checked')?.value ?? 'relight';
  }

  function renderLooks() {
    d.presets.replaceChildren();
    for (const entry of LOOKS) {
      const button = el('button');
      button.type = 'button';
      button.setAttribute('role', 'radio');
      button.setAttribute('aria-checked', look === entry.id ? 'true' : 'false');
      const swatch = el('i');
      swatch.style.background = entry.lights.length > 1 ? `linear-gradient(90deg, ${entry.lights[0].color} 50%, ${entry.lights[1].color} 50%)` : entry.lights[0].color;
      button.append(swatch, entry.name);
      button.addEventListener('click', () => {
        look = entry.id;
        lights = entry.lights.map((light) => ({ ...light }));
        renderLooks();
        renderLights();
      });
      d.presets.append(button);
    }
  }

  function renderLights() {
    d.lights.replaceChildren();
    lights.forEach((light, index) => {
      const row = el('div', 'layer-light');
      const colour = el('input');
      colour.type = 'color';
      colour.value = light.color;
      colour.setAttribute('aria-label', `Light ${index + 1} colour`);
      const slider = (label, key, min, max, hint) => {
        const wrap = el('label', '', label);
        const input = el('input');
        input.type = 'range';
        input.min = min;
        input.max = max;
        input.value = light[key];
        input.title = hint;
        input.setAttribute('aria-label', `Light ${index + 1} ${label.toLowerCase()}`);
        input.addEventListener('input', () => {
          light[key] = Number(input.value);
          look = null;
          renderLooks();
        });
        wrap.append(input);
        return wrap;
      };
      colour.addEventListener('input', () => {
        light.color = colour.value;
        look = null;
        renderLooks();
      });
      row.append(
        colour,
        slider('From', 'az', -180, 180, 'Left of frame ← front → right of frame; the ends are behind the subject'),
        slider('Height', 'el', -60, 90, 'Below ← eye level → overhead'),
        slider('Strength', 'brightness', 0, 100, 'Subtle ← → strong'),
        slider('Softness', 'softness', 0, 100, 'Hard shadows ← → soft, wrapping light'),
      );
      if (lights.length > 1) {
        const remove = el('button', 'remove', '✕');
        remove.type = 'button';
        remove.setAttribute('aria-label', `Remove light ${index + 1}`);
        remove.addEventListener('click', () => {
          lights.splice(index, 1);
          look = null;
          renderLooks();
          renderLights();
        });
        row.append(remove);
      } else {
        row.append(el('span'));
      }
      d.lights.append(row);
    });
    d.addLight.hidden = lights.length >= MAX_LIGHTS;
  }

  function note(text, tone = '') {
    d.note.textContent = text;
    d.note.dataset.tone = tone;
  }

  function applyKind() {
    const k = kind();
    const spec = KINDS[k];
    d.title.textContent = current?.areaOf ? `Change the area: ${spec.title}` : current?.replaces ? `Redo: ${spec.title}` : spec.title;
    d.icon.setAttribute('href', `#${spec.icon}`);
    d.intro.textContent = current?.areaOf ? 'The same edit, blended into another part of the frame. Nothing is sent to the model, so this is free.' : spec.intro;
    d.relight.hidden = k !== 'relight';
    d.promptLabel.textContent = spec.promptLabel;
    d.prompt.placeholder = spec.placeholder;
    validate();
  }

  function showRange() {
    const range = current.range;
    const into = range.start - range.shot.start;
    d.from.value = seconds(into).toFixed(2);
    d.to.value = seconds(into + range.length).toFixed(2);
    d.from.max = d.to.max = seconds(range.shot.length).toFixed(2);
    d.length.textContent = `${seconds(range.length).toFixed(2)} s`;
    renderBand(range);
  }

  function readRange() {
    const sequence = getSequence();
    const shot = layout(sequence).find((item) => item.id === current.range.shot.id);
    if (!shot) return;
    const from = Math.max(0, Math.min(shot.length - 1, secondsToFrames(Number(d.from.value) || 0, sequence.rate)));
    const to = Math.max(from + 1, Math.min(shot.length, secondsToFrames(Number(d.to.value) || 0, sequence.rate)));
    current.range = rangeInShot(sequence, shot.start + from, shot.start + to);
    showRange();
    validate();
  }

  function validate() {
    if (!current || !options) {
      d.submit.disabled = true;
      return;
    }
    const k = kind();
    const model = chosenModel();
    const length = seconds(current.range.length);
    let problem = '';
    if (current.areaOf) {
      d.submit.disabled = false;
      note('Free: the edit you already have is blended into the new area on this computer.');
      return;
    }
    if (length < options.min_seconds) problem = `Make the range at least ${options.min_seconds} seconds long.`;
    else if (length > options.max_seconds + 1e-6) problem = `Make the range ${options.max_seconds} seconds or shorter; edit a longer stretch in parts.`;
    else if (k === 'relight' && !lights.length) problem = 'Add a light, or pick a look.';
    else if (k === 'prompt_edit' && !d.prompt.value.trim()) problem = 'Describe the change to make.';
    else if (model?.paid && !options.configured) problem = 'Connect OpenRouter in the studio’s Settings to use this model, or choose Offline preview.';
    else if (model?.paid && !options.storage_ready) problem = 'Connect media storage in the studio’s Settings first: the provider downloads the range from there.';
    else if (model?.paid && getItem(current.range.shot.take.media_id)?.offline) problem = 'This shot is an offline preview, so a paid model can’t edit it. Choose Offline preview to try the layer.';
    if (problem) {
      note(problem, 'warning');
      d.submit.disabled = true;
      return;
    }
    d.submit.disabled = false;
    if (!model?.paid) note('Free. Makes a stand-in on this computer (a tint for Relight, black and white for an edit) so you can try layers.');
    else note(`${model.name}: about ${money(priceFor(model, length))} for ${length.toFixed(2)} s, paid through OpenRouter. ${model.note}.`);
  }

  // ---- the area: where in the frame the edit applies -------------------------------------

  const DEFAULT_AREA = { x: 0.3, y: 0.25, w: 0.4, h: 0.5 };
  const areaPart = () => d.form.querySelector('input[name="layer-area"]:checked')?.value === 'part';

  function drawArea() {
    const canvas = d.areaCanvas;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (still) ctx.drawImage(still, 0, 0, canvas.width, canvas.height);
    const box = area ?? DEFAULT_AREA;
    const x = box.x * canvas.width;
    const y = box.y * canvas.height;
    const w = box.w * canvas.width;
    const h = box.h * canvas.height;
    ctx.save();
    ctx.fillStyle = 'rgba(23, 25, 29, 0.55)';
    ctx.beginPath();
    ctx.rect(0, 0, canvas.width, canvas.height);
    ctx.rect(x, y, w, h);
    ctx.fill('evenodd');
    ctx.strokeStyle = '#9b7bff';
    ctx.lineWidth = 3;
    ctx.setLineDash([8, 5]);
    ctx.strokeRect(x, y, w, h);
    ctx.restore();
    const pct = (v) => Math.round(v * 100);
    d.areaText.textContent = `${pct(box.w)}% × ${pct(box.h)}% of the frame. Drag on the picture to draw another area; outside it nothing changes.`;
  }

  // The range's first frame, from the shot's editing proxy (or its original file).
  function loadStill(range) {
    still = null;
    drawArea();
    const mediaId = range.shot.take.media_id;
    const url = media.resolveSource(mediaId) ?? `${base}/film-media/${encodeURIComponent(mediaId)}`;
    const video = document.createElement('video');
    video.muted = true;
    video.preload = 'auto';
    video.playsInline = true;
    const source = sourceRange(range, getSequence().rate);
    video.addEventListener('loadeddata', () => {
      video.currentTime = frameToMediaTime(source.sourceIn, getSequence().rate);
    }, { once: true });
    video.addEventListener('seeked', () => {
      if (!video.videoWidth) return;
      const frame = document.createElement('canvas');
      frame.width = video.videoWidth;
      frame.height = video.videoHeight;
      frame.getContext('2d').drawImage(video, 0, 0);
      still = frame;
      d.areaCanvas.height = Math.round((d.areaCanvas.width * frame.height) / frame.width);
      d.areaCanvas.style.aspectRatio = `${frame.width} / ${frame.height}`;
      drawArea();
      video.removeAttribute('src');
      video.load();
    }, { once: true });
    video.src = url;
  }

  function showArea() {
    d.areaBox.hidden = !areaPart();
    if (areaPart()) {
      if (!area) area = { ...DEFAULT_AREA };
      drawArea();
    }
    validate();
  }

  function areaPoint(event) {
    const box = d.areaCanvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)),
      y: Math.max(0, Math.min(1, (event.clientY - box.top) / box.height)),
    };
  }

  d.areaCanvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    areaDrag = areaPoint(event);
    d.areaCanvas.setPointerCapture(event.pointerId);
  });
  d.areaCanvas.addEventListener('pointermove', (event) => {
    if (!areaDrag) return;
    const at = areaPoint(event);
    const x = Math.min(at.x, areaDrag.x);
    const y = Math.min(at.y, areaDrag.y);
    const w = Math.abs(at.x - areaDrag.x);
    const h = Math.abs(at.y - areaDrag.y);
    if (w >= 0.02 && h >= 0.02) {
      area = { x, y, w, h };
      drawArea();
    }
  });
  const endAreaDrag = () => {
    areaDrag = null;
  };
  d.areaCanvas.addEventListener('pointerup', endAreaDrag);
  d.areaCanvas.addEventListener('pointercancel', endAreaDrag);
  // Arrow keys nudge the area, for keyboard users.
  d.areaCanvas.tabIndex = 0;
  d.areaCanvas.addEventListener('keydown', (event) => {
    const step = event.shiftKey ? 0.05 : 0.01;
    const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
    if (!move || !area) return;
    event.preventDefault();
    area = { ...area, x: Math.max(0, Math.min(1 - area.w, area.x + move[0])), y: Math.max(0, Math.min(1 - area.h, area.y + move[1])) };
    drawArea();
  });

  function areaBody() {
    if (!areaPart() || !area) return null;
    const round = (v) => Math.round(v * 1000) / 1000;
    const box = { x: round(area.x), y: round(area.y), w: round(area.w), h: round(area.h) };
    box.w = Math.min(box.w, round(1 - box.x));
    box.h = Math.min(box.h, round(1 - box.y));
    return { ...box, feather: Number(d.feather.value) / 100 };
  }

  function setAreaChoice(value) {
    d.form.querySelector(`input[name="layer-area"][value="${value ? 'part' : 'all'}"]`).checked = true;
  }

  async function open(k, clipId = null, preset = null) {
    const sequence = getSequence();
    if (!sequence || !sequence.primary.length) {
      setStatus('Add a clip to the film first.', 'warning');
      return;
    }
    let range = preset?.range ?? markRange();
    if (!range) {
      const id = clipId ?? clipAt(sequence, transport.playhead)?.clip.id;
      const shot = layout(sequence).find((item) => item.id === id);
      if (!shot) {
        setStatus('Select a clip, or mark a range with I and O, first.', 'warning');
        return;
      }
      range = rangeInShot(sequence, shot.start, shot.end);
    }
    try {
      await loadOptions();
    } catch (error) {
      setStatus(error.message, 'error');
      return;
    }
    const maxFrames = secondsToFrames(options.max_seconds, sequence.rate);
    if (range.length > maxFrames) range = rangeInShot(sequence, range.start, range.start + maxFrames);
    current = { range, replaces: preset?.replaces ?? null, requestId: crypto.randomUUID(), areaOf: preset?.areaOf ?? null };
    d.form.classList.toggle('layer-area-only', Boolean(current.areaOf));
    area = preset?.area ? { x: preset.area.x, y: preset.area.y, w: preset.area.w, h: preset.area.h } : null;
    d.feather.value = String(Math.round((preset?.area?.feather ?? 0.04) * 100));
    setAreaChoice(Boolean(preset?.area) || Boolean(preset?.areaOf));
    loadStill(range);
    d.form.querySelector(`input[name="layer-kind"][value="${k}"]`).checked = true;
    lights = (preset?.lights?.length ? preset.lights : LOOKS[0].lights).map((light) => ({ ...light }));
    look = preset ? (LOOKS.find((entry) => entry.name === preset.look)?.id ?? null) : LOOKS[0].id;
    d.prompt.value = preset?.prompt ?? '';
    d.model.replaceChildren(...options.models.map((model) => {
      const option = el('option', '', model.paid ? `${model.name} · ${money(model.usd_per_second)}/s` : model.name);
      option.value = model.id;
      return option;
    }));
    const defaultModel = preset?.model ?? (options.configured ? options.default_model : 'offline');
    d.model.value = options.models.some((model) => model.id === defaultModel) ? defaultModel : options.default_model;
    d.dissolve.value = String(preset?.dissolve ?? DEFAULT_DISSOLVE);
    renderLooks();
    renderLights();
    showRange();
    applyKind();
    showArea();
    d.submit.textContent = current.areaOf ? 'Use this area (free)' : 'Make the layer';
    d.dialog.showModal();
  }

  function openRedo(entry, item) {
    const layer = item.layer;
    const sequence = getSequence();
    const range = rangeInShot(sequence, entry.start, entry.start + entry.length);
    if (!range) return;
    open(layer.operation, null, {
      range, replaces: entry.clip.id, lights: layer.lights, look: layer.preset, prompt: layer.prompt,
      model: item.model, dissolve: entry.clip.fade_in, area: layer.area,
    });
  }

  function openArea(entry, item) {
    const layer = item.layer;
    const range = rangeInShot(getSequence(), entry.start, entry.start + entry.length);
    if (!range) return;
    open(layer.operation, null, {
      range, replaces: entry.clip.id, areaOf: item.id, lights: layer.lights, look: layer.preset, prompt: layer.prompt,
      model: item.model, dissolve: entry.clip.fade_in, area: layer.area,
    });
  }

  function close() {
    current = null;
    if (d.dialog.open) d.dialog.close();
    renderBand();
  }

  d.form.addEventListener('change', (event) => {
    if (event.target.name === 'layer-kind') applyKind();
    if (event.target.name === 'layer-area') showArea();
  });
  d.from.addEventListener('change', readRange);
  d.to.addEventListener('change', readRange);
  d.prompt.addEventListener('input', validate);
  d.model.addEventListener('change', validate);
  d.addLight.addEventListener('click', () => {
    if (lights.length >= MAX_LIGHTS) return;
    lights.push({ color: '#ffffff', az: 120, el: 20, brightness: 50, softness: 40 });
    look = null;
    renderLooks();
    renderLights();
    validate();
  });
  d.cancel.addEventListener('click', close);
  d.dialog.addEventListener('close', () => {
    current = null;
    renderBand();
  });
  d.form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!current || d.submit.disabled) return;
    const k = kind();
    const sequence = getSequence();
    if (current.areaOf) {
      d.submit.disabled = true;
      try {
        const item = await call(`/layers/${encodeURIComponent(current.areaOf)}/area`, { request_id: current.requestId, area: areaBody() });
        addJob({
          id: item.id, kind: k, status: 'working', shotId: current.range.shot.id, offset: current.range.start - current.range.shot.start,
          length: current.range.length, dissolve: Number(d.dissolve.value), replaces: current.replaces, detail: 'New area',
        });
        close();
        setStatus('Blending the edit into the new area…');
      } catch (error) {
        note(error.message, 'error');
        d.submit.disabled = false;
      }
      return;
    }
    const source = sourceRange(current.range, sequence.rate);
    const lookEntry = LOOKS.find((entry) => entry.id === look);
    const body = {
      request_id: current.requestId, video_id: source.mediaId, operation: k, start: source.startS, end: source.endS,
      model: d.model.value, prompt: d.prompt.value.trim(), preset: k === 'relight' ? (lookEntry?.name ?? 'Custom light') : '',
      lights: k === 'relight' ? lights : [],
      area: areaBody(),
    };
    d.submit.disabled = true;
    note('Sending…');
    try {
      const item = await call('/layers', body);
      addJob({
        id: item.id, kind: k, status: 'working', shotId: current.range.shot.id, offset: current.range.start - current.range.shot.start,
        length: current.range.length, dissolve: Number(d.dissolve.value), replaces: current.replaces,
        detail: body.preset || body.prompt.slice(0, 60),
      });
      clearMark();
      close();
      setStatus(`${KINDS[k].working}… The layer appears over the range when it is ready; keep editing meanwhile.`);
    } catch (error) {
      note(error.message, 'error');
      d.submit.disabled = false;
    }
  });

  // ---- jobs: made on the server, placed when ready ----------------------------------------------

  function remember() {
    try {
      localStorage.setItem(storeKey, JSON.stringify(jobs));
    } catch {
      // Private windows may refuse storage; jobs still work until reload.
    }
  }

  function addJob(job) {
    jobs = [job, ...jobs.filter((entry) => entry.id !== job.id)];
    remember();
    render();
    poll();
  }

  function dropJob(id) {
    jobs = jobs.filter((entry) => entry.id !== id);
    remember();
    render();
  }

  async function resume(job) {
    try {
      await call(`/videos/${encodeURIComponent(job.id)}/resume`, {});
      job.status = 'working';
      job.error = '';
      remember();
      render();
      poll();
    } catch (error) {
      setStatus(error.message, 'error');
    }
  }

  async function placeJob(job) {
    const sequence = getSequence();
    const shot = layout(sequence).find((item) => item.id === job.shotId);
    if (!shot) {
      setStatus('A finished AI edit’s shot is no longer in the film. The video is in Media.', 'warning');
      dropJob(job.id);
      return;
    }
    const frames = mediaFrames(job.id, job.length);
    const range = rangeInShot(sequence, shot.start + job.offset, shot.start + Math.min(shot.length, job.offset + job.length));
    const commands = [];
    let target = sequence;
    if (job.replaces && find(job.replaces)) {
      commands.push({ op: 'remove_lane_clip', lane_clip_id: job.replaces });
      target = { ...sequence, lanes: sequence.lanes.map((lane) => ({ ...lane, clips: lane.clips.filter((clip) => clip.id !== job.replaces) })) };
    }
    const placing = placeLayerCommands(target, { range, mediaId: job.id, frames, laneId: newId(), clipId: newId(), dissolve: job.dissolve ?? DEFAULT_DISSOLVE });
    if (!placing) return;
    commands.push(...placing);
    const outcome = await edit(commands, job.replaces ? `Redo ${KINDS[job.kind].title.toLowerCase()} layer` : `Add ${KINDS[job.kind].title.toLowerCase()} layer`);
    if (outcome.ok) {
      dropJob(job.id);
      select(placing[placing.length - 1].clip.id);
      setStatus(job.replaces ? `${KINDS[job.kind].title} layer updated. Undo brings the previous one back.` : `${KINDS[job.kind].title} layer added over its range. Undo removes it.`);
    }
  }

  function poll() {
    clearTimeout(pollTimer);
    if (!jobs.some((job) => job.status === 'working')) return;
    pollTimer = setTimeout(async () => {
      let found = null;
      try {
        found = (await call('/videos')).items || [];
      } catch {
        found = null;
      }
      if (found) {
        const ready = [];
        for (const job of jobs) {
          if (job.status !== 'working') continue;
          const item = found.find((entry) => entry.id === job.id);
          if (!item) {
            job.status = 'failed';
            job.error = 'This edit is no longer on the server.';
          } else if (item.status === 'complete') {
            ready.push(job);
          } else if (STOPPED.includes(item.status)) {
            job.status = item.status === 'waiting' ? 'waiting' : 'failed';
            job.error = item.error || 'The edit did not finish. The shot is unchanged.';
          }
        }
        remember();
        if (ready.length) {
          await loadVideos();
          for (const job of ready) await placeJob(job);
        }
        render();
      }
      poll();
    }, POLL_MS);
  }

  function restore() {
    try {
      const saved = JSON.parse(localStorage.getItem(storeKey) || '[]');
      if (Array.isArray(saved)) jobs = saved.filter((job) => job && KINDS[job.kind] && typeof job.id === 'string');
    } catch {
      jobs = [];
    }
    for (const job of jobs) if (job.status !== 'failed') job.status = 'working';
    render();
    poll();
  }

  return {
    render,
    restore,
    open,
    setMark,
    clearMark,
    deleteSelected,
    sync,
    layersOfShot: (shotId) => layersOfShotCommands(getSequence(), shotId),
    clearSelection: () => select(null),
    get selected() {
      return selected;
    },
  };
}
