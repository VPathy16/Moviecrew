// The timeline: ruler, primary storyline, playhead, skimmer, and the
// pointer and keyboard gestures on them. Drags show a local preview only;
// on drop one command is sent and the timeline is redrawn from whatever
// sequence the server returns.

import {
  boundaryAt,
  boundaryFrame,
  clipIndex,
  duration,
  formatTimecode,
  layout,
  moveIndex,
  pxToBoundary,
  pxToFrame,
  timecodeBase,
  trimRange,
} from './model.js';
import { cssUrl } from './media.js';
import {
  AUDIO_LANE_KINDS,
  LANE_KIND_NAMES,
  findLaneClip,
  fitsInLane,
  laneLayout,
  laneTrim,
  placeLaneClipCommands,
  snapMove,
  snapPoints,
  snap,
} from './lanes.js';

const MAX_PX_PER_FRAME = 40;
const MIN_PX_PER_FRAME = 0.005;
const TAIL_PX = 240; // empty room after the last clip
const DRAG_THRESHOLD_PX = 4;
const TRACK_TOP_GAP = 12; // between the ruler and the storyline
const LANE_GAP = 14; // between the storyline and the first lane
const LANE_SPACING = 4;
const SNAP_PX = 8;
const MEDIA_TYPES = { video: 'application/x-moviecrew-video', audio: 'application/x-moviecrew-audio' };

/** The drag-and-drop types the media browser sets, so a drop knows what it carries. */
export { MEDIA_TYPES };

export function createTimeline({ elements, transport, media, labels, getSequence, getSelected, select, edit, makeId, onDropMedia }) {
  const { scroll, content, ruler, track, lanes: lanesBox, heads, marker, skimmer, playhead, empty } = elements;
  let pxPerFrame = 2;
  let fitted = false; // zoom follows the window until the user zooms
  let skimming = true;
  let snapping = true;
  let gesture = null; // the drag in progress
  const nodes = new Map(); // clip id -> element
  const laneNodes = new Map(); // lane clip id -> element
  const stems = new Map(); // lane clip id -> connection line element
  const rowNodes = new Map(); // lane id -> row background element
  let dropRow = null; // the "new lane" row shown while dragging

  // ---- geometry ------------------------------------------------------------------

  const frameX = (frame) => frame * pxPerFrame;

  function contentX(clientX) {
    return clientX - content.getBoundingClientRect().left;
  }

  function fitScale() {
    const sequence = getSequence();
    const total = sequence ? duration(sequence) : 0;
    const width = scroll.clientWidth - 48;
    if (!total || width <= 0) return 2;
    return Math.min(MAX_PX_PER_FRAME, Math.max(MIN_PX_PER_FRAME, width / total));
  }

  function setScale(next, anchorFrame) {
    const clamped = Math.min(MAX_PX_PER_FRAME, Math.max(MIN_PX_PER_FRAME, next));
    const anchor = anchorFrame ?? transport.playhead;
    const screenX = frameX(anchor) - scroll.scrollLeft;
    pxPerFrame = clamped;
    render();
    scroll.scrollLeft = Math.max(0, frameX(anchor) - screenX);
    drawRuler();
  }

  // ---- ruler -----------------------------------------------------------------------

  // Tick spacing in frames: the smallest "nice" step at least ~70 px apart.
  function tickStep(rate) {
    const base = timecodeBase(rate);
    const steps = [1, 2, 5, 10, base / 2, base, base * 2, base * 5, base * 10, base * 15, base * 30, base * 60, base * 120, base * 300, base * 600, base * 1800, base * 3600]
      .filter((n) => Number.isInteger(n) && n > 0)
      .sort((a, b) => a - b);
    return steps.find((n) => n * pxPerFrame >= 96) || steps[steps.length - 1];
  }

  function drawRuler() {
    const sequence = getSequence();
    const width = scroll.clientWidth;
    const height = ruler.clientHeight || 28;
    const ratio = window.devicePixelRatio || 1;
    if (ruler.width !== Math.round(width * ratio) || ruler.height !== Math.round(height * ratio)) {
      ruler.width = Math.round(width * ratio);
      ruler.height = Math.round(height * ratio);
      ruler.style.width = `${width}px`;
    }
    const ctx = ruler.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (!sequence) return;
    const rate = sequence.rate;
    const step = tickStep(rate);
    const minor = Math.max(1, step / 5);
    const left = scroll.scrollLeft;
    const first = Math.max(0, Math.floor(left / pxPerFrame / minor) * minor);
    const last = (left + width) / pxPerFrame;
    ctx.font = '11px ui-monospace, Menlo, monospace';
    ctx.textBaseline = 'top';
    const total = duration(sequence);
    for (let frame = first; frame <= last; frame += minor) {
      const x = Math.round(frame * pxPerFrame - left) + 0.5;
      const major = frame % step === 0;
      ctx.strokeStyle = frame <= total ? (major ? '#a5abb5' : '#5a606a') : '#3a3f47';
      ctx.beginPath();
      ctx.moveTo(x, major ? height - 12 : height - 6);
      ctx.lineTo(x, height);
      ctx.stroke();
      if (major) {
        ctx.fillStyle = frame <= total ? '#a5abb5' : '#5a606a';
        ctx.fillText(formatTimecode(frame, rate), x + 3, 4);
      }
    }
  }

  // ---- clips -----------------------------------------------------------------------

  // Fill a clip with filmstrip tiles at their own aspect, each showing the
  // tile nearest the source frame under its left edge.
  function fillStrip(strip, take, length, width) {
    const info = media.filmstrip(take.media_id);
    const height = track.clientHeight || 76;
    const wanted = info ? `${info.url}|${take.source_in}|${length}|${Math.round(width)}|${height}|${info.tiles}|${info.frames}` : 'none';
    if (strip.dataset.key === wanted) return;
    strip.dataset.key = wanted;
    strip.replaceChildren();
    if (!info) return;
    const tileWidth = (height * info.tileWidth) / info.tileHeight;
    const total = info.frames || length;
    const count = Math.min(400, Math.ceil(width / tileWidth));
    const sheetWidth = info.tiles * tileWidth;
    for (let k = 0; k < count; k++) {
      const x = k * tileWidth;
      const frame = take.source_in + Math.min(length - 1, Math.floor(x / pxPerFrame));
      const tileIndex = Math.min(info.tiles - 1, Math.max(0, Math.floor((frame / total) * info.tiles)));
      const tile = document.createElement('div');
      tile.className = 'clip-tile';
      tile.style.left = `${x}px`;
      tile.style.width = `${Math.ceil(tileWidth)}px`;
      tile.style.backgroundImage = cssUrl(info.url);
      tile.style.backgroundSize = `${sheetWidth}px ${height}px`;
      tile.style.backgroundPosition = `${-tileIndex * tileWidth}px 0`;
      strip.append(tile);
    }
  }

  function clipNode(id) {
    let node = nodes.get(id);
    if (node) return node;
    node = document.createElement('div');
    node.className = 'clip';
    node.id = `clip-${id.replace(/[^A-Za-z0-9_-]/g, '_')}`;
    node.setAttribute('role', 'option');
    node.dataset.clipId = id;
    const strip = document.createElement('div');
    strip.className = 'clip-strip';
    const label = document.createElement('div');
    label.className = 'clip-label';
    const name = document.createElement('span');
    name.className = 'clip-name';
    const flags = document.createElement('span');
    flags.className = 'clip-flags';
    const takes = document.createElement('span');
    takes.className = 'clip-takes';
    label.append(takes, name, flags);
    const handleIn = document.createElement('div');
    handleIn.className = 'clip-handle in';
    handleIn.dataset.edge = 'in';
    const handleOut = document.createElement('div');
    handleOut.className = 'clip-handle out';
    handleOut.dataset.edge = 'out';
    const readout = document.createElement('div');
    readout.className = 'clip-readout';
    readout.hidden = true;
    node.append(strip, label, handleIn, handleOut, readout);
    node.addEventListener('keydown', onClipKey);
    node.addEventListener('focus', () => {
      if (getSelected() !== id) select(id);
    });
    nodes.set(id, node);
    track.append(node);
    return node;
  }

  function place(node, item) {
    node.style.left = `${frameX(item.start)}px`;
    node.style.width = `${Math.max(2, frameX(item.length))}px`;
    node.classList.toggle('narrow', frameX(item.length) < 36);
  }

  function describe(item, sequence) {
    const label = labels().get(item.take.media_id);
    const seconds = (item.length * sequence.rate.den) / sequence.rate.num;
    const parts = [`Clip ${item.index + 1} of ${sequence.primary.length}`, label.long, `${seconds.toFixed(2)} seconds`];
    if (item.clip.takes.length > 1) parts.push(`${item.clip.takes.length} takes`);
    if (item.clip.mute) parts.push('muted');
    else if (item.clip.gain_db) parts.push(`${item.clip.gain_db > 0 ? '+' : ''}${item.clip.gain_db} dB`);
    return parts.join(', ');
  }

  function render(overrides = {}) {
    const sequence = getSequence();
    if (!sequence) return;
    if (fitted) pxPerFrame = fitScale();
    const items = layout(sequence, overrides);
    const total = items.length ? items[items.length - 1].end : 0;
    const laneEnd = Math.max(total, ...laneLayout(sequence).flatMap((row) => row.items.map((item) => item.end)));
    content.style.width = `${Math.max(scroll.clientWidth, frameX(laneEnd) + TAIL_PX)}px`;
    const selected = getSelected();
    const seen = new Set();
    const focusedId = document.activeElement?.dataset?.clipId;
    for (const item of items) {
      seen.add(item.id);
      const node = clipNode(item.id);
      place(node, item);
      const strip = node.querySelector('.clip-strip');
      fillStrip(strip, item.take, item.length, frameX(item.length));
      const label = labels().get(item.take.media_id);
      node.querySelector('.clip-name').textContent = label.short;
      const takes = node.querySelector('.clip-takes');
      takes.hidden = item.clip.takes.length < 2;
      takes.textContent = `${item.clip.takes.length} takes`;
      node.querySelector('.clip-flags').textContent = item.clip.mute ? 'muted' : item.clip.gain_db ? `${item.clip.gain_db > 0 ? '+' : ''}${item.clip.gain_db} dB` : '';
      node.classList.toggle('is-muted', Boolean(item.clip.mute));
      node.setAttribute('aria-label', describe(item, sequence));
      node.title = `${label.long}\n${formatTimecode(item.length, sequence.rate)}`;
    }
    for (const [id, node] of nodes) {
      if (!seen.has(id)) {
        node.remove();
        nodes.delete(id);
      }
    }
    // Keep DOM order = storyline order, for screen readers and tabbing. Only
    // reorder when it differs: moving a node drops its pointer capture.
    const order = items.map((item) => nodes.get(item.id));
    if (order.some((node, i) => track.children[i] !== node)) for (const node of order) track.append(node);
    const lanesBottom = renderLanes(overrides.lanes || {});
    content.style.height = `${Math.max(scroll.clientHeight, lanesBottom + laneH() + 24)}px`;
    if (heads) heads.style.height = content.style.height;
    updateSelection(selected);
    const focusedLane = document.activeElement?.dataset?.laneClipId;
    if (focusedId && nodes.has(focusedId)) nodes.get(focusedId).focus({ preventScroll: true });
    else if (focusedLane && laneNodes.has(focusedLane)) laneNodes.get(focusedLane).focus({ preventScroll: true });
    empty.hidden = items.length > 0;
    drawRuler();
    movePlayhead();
  }

  function updateSelection(selected = getSelected()) {
    const sequence = getSequence();
    const ids = sequence ? sequence.primary.map((c) => c.id) : [];
    const focusable = selected && nodes.has(selected) ? selected : ids[0];
    for (const [id, node] of nodes) {
      node.setAttribute('aria-selected', id === selected ? 'true' : 'false');
      node.tabIndex = id === focusable ? 0 : -1;
    }
    for (const [id, node] of laneNodes) {
      node.setAttribute('aria-selected', id === selected ? 'true' : 'false');
      node.tabIndex = id === selected ? 0 : -1;
      stems.get(id)?.classList.toggle('is-selected', id === selected);
    }
    if (selected && nodes.has(selected)) track.setAttribute('aria-activedescendant', nodes.get(selected).id);
    else track.removeAttribute('aria-activedescendant');
  }

  // ---- rows: storyline and lanes ----------------------------------------------------

  const rulerHeight = () => ruler.clientHeight || 28;
  const trackTop = () => rulerHeight() + TRACK_TOP_GAP;
  const trackHeight = () => track.clientHeight || 76;
  const laneH = () => parseFloat(getComputedStyle(content).getPropertyValue('--lane-h')) || 46;
  const laneTop = (index) => trackTop() + trackHeight() + LANE_GAP + index * (laneH() + LANE_SPACING);

  /** The row under a content y: {zone: 'primary'} | {zone: 'lane', index} | {zone: 'new'} | null. */
  function rowAt(y) {
    const sequence = getSequence();
    const count = sequence ? sequence.lanes.length : 0;
    if (y >= trackTop() - 6 && y < trackTop() + trackHeight() + LANE_GAP / 2) return { zone: 'primary' };
    const first = laneTop(0) - LANE_GAP / 2;
    if (y < first) return y < trackTop() ? null : { zone: 'primary' };
    const index = Math.floor((y - laneTop(0) + LANE_SPACING / 2) / (laneH() + LANE_SPACING));
    if (index < count) return { zone: 'lane', index: Math.max(0, index) };
    return { zone: 'new' };
  }

  function contentY(clientY) {
    return clientY - content.getBoundingClientRect().top;
  }

  // Draw a clip's slice of a waveform, with its fades as a darkened ramp.
  function drawWave(canvas, clip, width) {
    const peaks = media.waveform(clip.media_id);
    const total = media.frames(clip.media_id) || clip.source_out;
    const cssWidth = Math.max(1, Math.round(width));
    const drawWidth = Math.min(cssWidth, 4096);
    const height = Math.max(8, laneH() - 20);
    const key = `${peaks ? peaks.length : 'none'}|${clip.source_in}|${clip.source_out}|${clip.fade_in}|${clip.fade_out}|${drawWidth}|${clip.mute}|${clip.gain_db}`;
    canvas.style.width = `${cssWidth}px`;
    if (canvas.dataset.key === key) return;
    canvas.dataset.key = key;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(drawWidth * ratio);
    canvas.height = Math.round(height * ratio);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, drawWidth, height);
    if (!peaks || !peaks.length) return;
    const length = clip.source_out - clip.source_in;
    const scale = Math.min(1, Math.pow(10, (clip.gain_db || 0) / 20));
    ctx.fillStyle = clip.mute ? '#6b7079' : '#8fd3c7';
    const middle = height / 2;
    for (let x = 0; x < drawWidth; x++) {
      const frame = clip.source_in + (x / drawWidth) * length;
      const bucket = Math.min(peaks.length - 1, Math.floor((frame / total) * peaks.length));
      const local = (x / drawWidth) * length;
      let fade = 1;
      if (clip.fade_in && local < clip.fade_in) fade = local / clip.fade_in;
      if (clip.fade_out && length - local < clip.fade_out) fade = Math.min(fade, (length - local) / clip.fade_out);
      const h = Math.max(1, peaks[bucket] * scale * fade * (height - 2));
      ctx.fillRect(x, middle - h / 2, 1, h);
    }
    // Fade ramps as lines from the corner to full height.
    ctx.strokeStyle = '#f4f1eb';
    ctx.lineWidth = 1;
    if (clip.fade_in) {
      const w = (clip.fade_in / length) * drawWidth;
      ctx.beginPath();
      ctx.moveTo(0, height);
      ctx.lineTo(w, 1);
      ctx.stroke();
    }
    if (clip.fade_out) {
      const w = (clip.fade_out / length) * drawWidth;
      ctx.beginPath();
      ctx.moveTo(drawWidth - w, 1);
      ctx.lineTo(drawWidth, height);
      ctx.stroke();
    }
  }

  function laneClipNode(id) {
    let node = laneNodes.get(id);
    if (node) return node;
    node = document.createElement('div');
    node.className = 'lclip';
    node.id = `lclip-${id.replace(/[^A-Za-z0-9_-]/g, '_')}`;
    node.setAttribute('role', 'option');
    node.dataset.laneClipId = id;
    const label = document.createElement('div');
    label.className = 'lclip-label';
    const wave = document.createElement('canvas');
    wave.className = 'lclip-wave';
    const handleIn = document.createElement('div');
    handleIn.className = 'clip-handle in';
    handleIn.dataset.edge = 'in';
    const handleOut = document.createElement('div');
    handleOut.className = 'clip-handle out';
    handleOut.dataset.edge = 'out';
    const readout = document.createElement('div');
    readout.className = 'clip-readout';
    readout.hidden = true;
    node.append(label, wave, handleIn, handleOut, readout);
    node.addEventListener('keydown', onLaneClipKey);
    node.addEventListener('focus', () => {
      if (getSelected() !== id) select(id);
    });
    laneNodes.set(id, node);
    lanesBox.append(node);
    const stem = document.createElement('div');
    stem.className = 'lclip-stem';
    stems.set(id, stem);
    lanesBox.append(stem);
    return node;
  }

  function placeLaneClip(node, item, top) {
    node.style.left = `${frameX(item.start)}px`;
    node.style.top = `${top}px`;
    node.style.width = `${Math.max(2, frameX(item.length))}px`;
    node.classList.toggle('narrow', frameX(item.length) < 36);
  }

  function rowNode(lane) {
    let node = rowNodes.get(lane.id);
    if (!node) {
      node = document.createElement('div');
      node.className = 'tl-lane';
      rowNodes.set(lane.id, node);
      lanesBox.prepend(node);
    }
    node.dataset.kind = lane.kind;
    return node;
  }

  function renderLanes(overrides = {}) {
    const sequence = getSequence();
    const rows = laneLayout(sequence, overrides);
    const seenClips = new Set();
    const seenRows = new Set();
    const anchors = new Map(layout(sequence).map((item) => [item.id, item]));
    const trackBottom = trackTop() + trackHeight();
    for (const row of rows) {
      seenRows.add(row.lane.id);
      const top = laneTop(row.index);
      const background = rowNode(row.lane);
      background.style.top = `${top}px`;
      background.style.height = `${laneH()}px`;
      for (const item of row.items) {
        const id = item.clip.id;
        seenClips.add(id);
        const node = laneClipNode(id);
        if (gesture?.laneClipId === id && gesture.kind !== 'lpress') continue; // the drag places it
        placeLaneClip(node, item, top + 1);
        node.dataset.kind = row.lane.kind;
        const label = labels().get(item.clip.media_id).short;
        node.querySelector('.lclip-label').textContent = `${label}${item.clip.mute ? ' · muted' : item.clip.gain_db ? ` · ${item.clip.gain_db > 0 ? '+' : ''}${item.clip.gain_db} dB` : ''}`;
        node.classList.toggle('is-muted', Boolean(item.clip.mute));
        drawWave(node.querySelector('.lclip-wave'), item.clip, frameX(item.length));
        const seconds = (item.length * sequence.rate.den) / sequence.rate.num;
        const anchor = item.clip.anchor_id ? anchors.get(item.clip.anchor_id) : null;
        node.setAttribute('aria-label', `${label} in ${row.lane.name}, ${seconds.toFixed(2)} seconds, ${anchor ? `connected to clip ${anchor.index + 1}` : 'not connected'}`);
        node.title = `${label}\n${row.lane.name} · ${formatTimecode(item.length, sequence.rate)}`;
        const stem = stems.get(id);
        stem.hidden = !anchor;
        stem.style.left = `${frameX(item.start)}px`;
        stem.style.top = `${trackBottom}px`;
        stem.style.height = `${Math.max(0, top + 1 - trackBottom)}px`;
      }
    }
    for (const [id, node] of laneNodes) {
      if (!seenClips.has(id)) {
        node.remove();
        laneNodes.delete(id);
        stems.get(id)?.remove();
        stems.delete(id);
      }
    }
    for (const [id, node] of rowNodes) {
      if (!seenRows.has(id)) {
        node.remove();
        rowNodes.delete(id);
      }
    }
    renderHeads(sequence);
    return rows.length ? laneTop(rows.length) : trackTop() + trackHeight() + LANE_GAP;
  }

  function showDropRow(show) {
    const sequence = getSequence();
    if (!show) {
      if (dropRow) dropRow.hidden = true;
      return;
    }
    if (!dropRow) {
      dropRow = document.createElement('div');
      dropRow.className = 'tl-lane tl-drop-row';
      dropRow.textContent = 'Drop here for a new lane';
      lanesBox.append(dropRow);
    }
    dropRow.hidden = false;
    dropRow.style.top = `${laneTop(sequence.lanes.length)}px`;
    dropRow.style.height = `${laneH()}px`;
    const needed = laneTop(sequence.lanes.length) + laneH() + 20;
    if (content.clientHeight < needed) content.style.height = `${needed}px`;
  }

  // ---- track headers ---------------------------------------------------------------------

  function renderHeads(sequence) {
    if (!heads) return;
    heads.replaceChildren();
    const primaryHead = document.createElement('div');
    primaryHead.className = 'tl-head is-primary';
    primaryHead.style.top = `${trackTop()}px`;
    primaryHead.style.height = `${trackHeight()}px`;
    const primaryName = document.createElement('span');
    primaryName.className = 'tl-head-name';
    primaryName.textContent = 'Storyline';
    const primaryKind = document.createElement('span');
    primaryKind.className = 'tl-head-kind';
    primaryKind.textContent = `${sequence.primary.length} clip${sequence.primary.length === 1 ? '' : 's'}`;
    primaryHead.append(primaryName, primaryKind);
    heads.append(primaryHead);
    sequence.lanes.forEach((lane, index) => {
      const head = document.createElement('div');
      head.className = 'tl-head';
      head.dataset.kind = lane.kind;
      head.style.top = `${laneTop(index)}px`;
      head.style.height = `${laneH()}px`;
      const name = document.createElement('button');
      name.type = 'button';
      name.className = 'tl-head-name plain';
      name.textContent = lane.name;
      name.title = 'Rename this lane';
      name.setAttribute('aria-label', `Rename lane ${lane.name}`);
      name.addEventListener('click', () => renameLane(lane, head, name));
      const kind = document.createElement('span');
      kind.className = 'tl-head-kind';
      const count = `${lane.clips.length} clip${lane.clips.length === 1 ? '' : 's'}`;
      kind.textContent = `${LANE_KIND_NAMES[lane.kind] || lane.kind} · ${lane.kind === 'video' ? 'not exported' : count}`;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'tl-head-remove plain';
      remove.textContent = '×';
      remove.title = lane.clips.length ? `Remove this lane and its ${lane.clips.length} clip${lane.clips.length === 1 ? '' : 's'} (Undo brings them back)` : 'Remove this lane';
      remove.setAttribute('aria-label', `Remove lane ${lane.name}`);
      remove.addEventListener('click', () => edit([{ op: 'remove_lane', lane_id: lane.id }], 'Remove lane'));
      head.append(name, kind, remove);
      heads.append(head);
    });
    const add = document.createElement('div');
    add.className = 'tl-head tl-head-add';
    add.style.top = `${laneTop(sequence.lanes.length)}px`;
    const label = document.createElement('label');
    label.className = 'sr-only';
    label.textContent = 'Add a lane';
    label.htmlFor = 'tl-add-lane';
    const select = document.createElement('select');
    select.id = 'tl-add-lane';
    select.title = 'Add an audio lane';
    const placeholder = new Option('+ Add lane', '');
    select.append(placeholder, ...AUDIO_LANE_KINDS.map((kind) => new Option(LANE_KIND_NAMES[kind], kind)));
    select.addEventListener('change', () => {
      const kind = select.value;
      select.value = '';
      if (kind) addLane(kind);
    });
    add.append(label, select);
    heads.append(add);
    heads.style.height = `${content.clientHeight}px`;
  }

  function addLane(kind) {
    const sequence = getSequence();
    const names = new Set(sequence.lanes.map((lane) => lane.name));
    const base = LANE_KIND_NAMES[kind];
    let name = base;
    for (let n = 2; names.has(name); n++) name = `${base} ${n}`;
    edit([{ op: 'add_lane', lane: { id: makeId(), kind, name, clips: [] } }], 'Add lane');
  }

  function renameLane(lane, head, button) {
    const input = document.createElement('input');
    input.type = 'text';
    input.value = lane.name;
    input.className = 'tl-head-input';
    input.setAttribute('aria-label', 'Lane name');
    input.maxLength = 60;
    let done = false;
    const finish = (save) => {
      if (done) return;
      done = true;
      const name = input.value.trim();
      input.replaceWith(button);
      if (save && name && name !== lane.name) edit([{ op: 'rename_lane', lane_id: lane.id, name }], 'Rename lane');
    };
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') finish(true);
      else if (event.key === 'Escape') finish(false);
      event.stopPropagation();
    });
    input.addEventListener('blur', () => finish(true));
    button.replaceWith(input);
    input.focus();
    input.select();
  }

  // ---- lane clip gestures ---------------------------------------------------------------

  lanesBox.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    const node = event.target.closest('.lclip');
    if (!node) {
      if (event.target.closest('.tl-lane')) select(null);
      return;
    }
    const sequence = getSequence();
    const id = node.dataset.laneClipId;
    const found = findLaneClip(sequence, id);
    if (!found) return;
    event.preventDefault();
    event.stopPropagation();
    node.setPointerCapture(event.pointerId);
    hideSkim();
    transport.pause();
    const row = laneLayout(sequence).find((r) => r.lane.id === found.lane.id);
    const item = row.items.find((i) => i.clip.id === id);
    const handle = event.target.closest('.clip-handle');
    gesture = {
      kind: handle ? 'ltrim' : 'lpress',
      laneClipId: id,
      node,
      edge: handle ? handle.dataset.edge : null,
      clip: found.clip,
      laneId: found.lane.id,
      laneIndex: found.laneIndex,
      start: item.start,
      startX: event.clientX,
      sourceFrames: media.frames(found.clip.media_id),
      proposal: { start: item.start, laneId: found.lane.id, source_in: found.clip.source_in, source_out: found.clip.source_out, newLane: false },
      points: snapPoints(sequence, { playhead: transport.playhead, exclude: id }),
    };
    select(id);
    node.focus({ preventScroll: true });
    if (handle) {
      node.classList.add('is-trimming');
      handle.classList.add('is-active');
    }
  });

  function onLaneDragMove(event) {
    const sequence = getSequence();
    const dx = event.clientX - gesture.startX;
    const tolerance = snapping ? Math.max(1, Math.round(SNAP_PX / pxPerFrame)) : 0;
    if (gesture.kind === 'lpress' && Math.abs(dx) >= DRAG_THRESHOLD_PX) {
      gesture.kind = 'lmove';
      gesture.node.classList.add('is-dragging');
    }
    if (gesture.kind === 'lmove') {
      const length = gesture.clip.source_out - gesture.clip.source_in;
      let start = Math.max(0, gesture.start + pxToBoundary(dx, pxPerFrame));
      if (tolerance) start = Math.max(0, snapMove(start, length, gesture.points, tolerance));
      const row = rowAt(contentY(event.clientY));
      let laneIndex = gesture.laneIndex;
      let newLane = false;
      if (row?.zone === 'lane') laneIndex = row.index;
      else if (row?.zone === 'new') newLane = true;
      const lane = sequence.lanes[laneIndex];
      const audioOk = AUDIO_LANE_KINDS.includes(lane.kind) || lane.id === gesture.laneId;
      const laneId = newLane || !audioOk ? gesture.laneId : lane.id;
      const fits = newLane || fitsInLane(sequence, laneId, start, length, gesture.laneClipId);
      gesture.proposal = { start, laneId, source_in: gesture.clip.source_in, source_out: gesture.clip.source_out, newLane };
      showDropRow(true);
      const top = newLane ? laneTop(sequence.lanes.length) : laneTop(sequence.lanes.findIndex((l) => l.id === laneId));
      placeLaneClip(gesture.node, { start, length }, top + 1);
      gesture.node.classList.toggle('is-blocked', !fits);
      gesture.fits = fits;
      showReadout(`${formatTimecode(start, sequence.rate)}${fits ? '' : ' · overlaps'}`);
      return;
    }
    if (gesture.kind === 'ltrim') {
      let delta = pxToBoundary(dx, pxPerFrame);
      if (tolerance) {
        const edgeFrame = gesture.edge === 'in' ? gesture.start + delta : gesture.start + (gesture.clip.source_out - gesture.clip.source_in) + delta;
        delta += snap(edgeFrame, gesture.points, tolerance) - edgeFrame;
      }
      const proposal = laneTrim(gesture.clip, gesture.start, gesture.edge, delta, gesture.sourceFrames);
      const length = proposal.source_out - proposal.source_in;
      const fits = fitsInLane(sequence, gesture.laneId, proposal.start, length, gesture.laneClipId);
      gesture.proposal = { ...proposal, laneId: gesture.laneId, newLane: false };
      gesture.fits = fits;
      placeLaneClip(gesture.node, { start: proposal.start, length }, laneTop(gesture.laneIndex) + 1);
      drawWave(gesture.node.querySelector('.lclip-wave'), { ...gesture.clip, ...proposal, fade_in: Math.min(gesture.clip.fade_in, length), fade_out: 0 }, frameX(length));
      gesture.node.classList.toggle('is-blocked', !fits);
      const change = length - (gesture.clip.source_out - gesture.clip.source_in);
      showReadout(`${change > 0 ? '+' : ''}${change}f · ${formatTimecode(length, sequence.rate)}${fits ? '' : ' · overlaps'}`);
    }
  }

  function showReadout(text) {
    const readout = gesture.node.querySelector('.clip-readout');
    readout.hidden = false;
    readout.textContent = text;
  }

  function finishLaneDrag(cancelled) {
    const done = gesture;
    gesture = null;
    done.node.classList.remove('is-dragging', 'is-trimming', 'is-blocked');
    done.node.querySelectorAll('.clip-handle').forEach((h) => h.classList.remove('is-active'));
    done.node.querySelector('.clip-readout').hidden = true;
    showDropRow(false);
    if (cancelled || done.kind === 'lpress') {
      render();
      return;
    }
    const sequence = getSequence();
    const proposal = done.proposal;
    let commands;
    let laneId = proposal.laneId;
    const prefix = [];
    if (proposal.newLane) {
      laneId = makeId();
      const kind = AUDIO_LANE_KINDS.includes(sequence.lanes[done.laneIndex].kind) ? sequence.lanes[done.laneIndex].kind : 'music';
      const names = new Set(sequence.lanes.map((lane) => lane.name));
      let name = LANE_KIND_NAMES[kind];
      for (let n = 2; names.has(name); n++) name = `${LANE_KIND_NAMES[kind]} ${n}`;
      prefix.push({ op: 'add_lane', lane: { id: laneId, kind, name, clips: [] } });
      commands = placeLaneClipCommands(sequence, done.laneClipId, { ...proposal, laneId: done.laneId });
      if (commands) commands[1] = { ...commands[1], lane_id: laneId };
      else commands = [{ op: 'remove_lane_clip', lane_clip_id: done.laneClipId }, { op: 'add_lane_clip', lane_id: laneId, clip: done.clip }];
    } else {
      commands = placeLaneClipCommands(sequence, done.laneClipId, proposal);
    }
    if (!commands) {
      render();
      return;
    }
    edit([...prefix, ...commands], done.kind === 'ltrim' ? 'Trim connected clip' : 'Move connected clip').then(() => render());
  }

  function onLaneClipKey(event) {
    const sequence = getSequence();
    const id = event.currentTarget.dataset.laneClipId;
    const found = findLaneClip(sequence, id);
    if (!found || event.metaKey || event.ctrlKey) return;
    const row = laneLayout(sequence).find((r) => r.lane.id === found.lane.id);
    const item = row.items.find((i) => i.clip.id === id);
    let handled = true;
    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && event.altKey) {
      const step = (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 10 : 1);
      const commands = placeLaneClipCommands(sequence, id, { start: Math.max(0, item.start + step), laneId: found.lane.id });
      if (commands) edit(commands, 'Nudge connected clip');
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      const target = sequence.lanes[found.laneIndex + (event.key === 'ArrowUp' ? -1 : 1)];
      if (target && AUDIO_LANE_KINDS.includes(target.kind)) {
        const commands = placeLaneClipCommands(sequence, id, { start: item.start, laneId: target.id });
        if (commands) edit(commands, 'Move connected clip');
      }
    } else if (event.code === 'Comma' || event.code === 'Period') {
      const delta = event.code === 'Comma' ? -1 : 1;
      const proposal = laneTrim(found.clip, item.start, event.shiftKey ? 'in' : 'out', delta, media.frames(found.clip.media_id));
      const commands = placeLaneClipCommands(sequence, id, { ...proposal, laneId: found.lane.id });
      if (commands) edit(commands, 'Trim connected clip');
    } else if (event.key === 'Enter') {
      transport.seek(item.start);
    } else {
      handled = false;
    }
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  // ---- dropping media from the browser ----------------------------------------------------

  function dragKind(event) {
    const types = [...(event.dataTransfer?.types || [])];
    if (types.includes(MEDIA_TYPES.video)) return 'video';
    if (types.includes(MEDIA_TYPES.audio)) return 'audio';
    return null;
  }

  function dropTarget(event, kind) {
    const sequence = getSequence();
    const row = rowAt(contentY(event.clientY));
    const frame = Math.max(0, pxToBoundary(contentX(event.clientX), pxPerFrame));
    // Picture always goes on the storyline: video lanes are not exported.
    if (kind === 'video') return { zone: 'primary', boundary: boundaryAt(sequence, frame) };
    if (row?.zone === 'lane') {
      const lane = sequence.lanes[row.index];
      if (AUDIO_LANE_KINDS.includes(lane.kind)) return { zone: 'lane', laneId: lane.id, frame };
    }
    return { zone: 'lane', laneId: null, frame };
  }

  scroll.addEventListener('dragover', (event) => {
    const kind = dragKind(event);
    if (!kind || !getSequence()) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    const target = dropTarget(event, kind);
    marker.hidden = false;
    const x = target.zone === 'primary' ? frameX(boundaryFrame(getSequence(), target.boundary)) : frameX(target.frame);
    marker.style.transform = `translateX(${x - 1}px)`;
    marker.classList.toggle('is-lane', target.zone === 'lane');
  });
  scroll.addEventListener('dragleave', (event) => {
    if (!scroll.contains(event.relatedTarget)) marker.hidden = true;
  });
  scroll.addEventListener('drop', (event) => {
    const kind = dragKind(event);
    marker.hidden = true;
    if (!kind) return;
    event.preventDefault();
    const mediaId = event.dataTransfer.getData(MEDIA_TYPES[kind]);
    if (!mediaId || !onDropMedia) return;
    onDropMedia({ mediaId, kind, ...dropTarget(event, kind) });
  });

  // ---- playhead & skimmer ----------------------------------------------------------

  let playheadFrame = 0;
  let rafPending = false;

  function movePlayhead() {
    playhead.style.transform = `translateX(${frameX(playheadFrame)}px)`;
  }

  transport.on('playhead', (frame) => {
    playheadFrame = frame;
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      movePlayhead();
      if (transport.playing && !gesture) keepVisible(playheadFrame);
    });
  });

  function keepVisible(frame) {
    const x = frameX(frame);
    const left = scroll.scrollLeft;
    const width = scroll.clientWidth;
    if (x < left || x > left + width - 24) scroll.scrollLeft = Math.max(0, x - width * 0.1);
  }

  function showSkimmer(frame) {
    skimmer.hidden = false;
    skimmer.style.transform = `translateX(${frameX(frame)}px)`;
  }

  function hideSkim() {
    skimmer.hidden = true;
    transport.endPreview();
  }

  // ---- pointer gestures ----------------------------------------------------------------

  function frameAtPointer(event) {
    return pxToFrame(contentX(event.clientX), pxPerFrame);
  }

  ruler.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    ruler.setPointerCapture(event.pointerId);
    transport.pause();
    hideSkim();
    gesture = { kind: 'scrub' };
    transport.seek(frameAtPointer(event));
  });
  ruler.addEventListener('pointermove', (event) => {
    if (gesture?.kind !== 'scrub') return;
    transport.seek(frameAtPointer(event));
  });
  const endScrub = () => {
    if (gesture?.kind === 'scrub') gesture = null;
  };
  ruler.addEventListener('pointerup', endScrub);
  ruler.addEventListener('pointercancel', endScrub);

  scroll.addEventListener('pointermove', (event) => {
    if (gesture) {
      onDragMove(event);
      return;
    }
    if (!skimming || event.buttons !== 0 || event.pointerType === 'touch') return;
    const sequence = getSequence();
    const frame = frameAtPointer(event);
    if (!sequence || frame < 0 || frame >= duration(sequence)) {
      hideSkim();
      return;
    }
    showSkimmer(frame);
    transport.preview(frame);
  });
  scroll.addEventListener('pointerleave', () => {
    if (!gesture) hideSkim();
  });
  scroll.addEventListener('scroll', () => {
    drawRuler();
    if (heads) heads.style.transform = `translateY(${-scroll.scrollTop}px)`;
  });

  track.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    const node = event.target.closest('.clip');
    if (!node) {
      select(null);
      return;
    }
    const sequence = getSequence();
    const id = node.dataset.clipId;
    const index = clipIndex(sequence, id);
    if (index < 0) return;
    event.preventDefault();
    node.setPointerCapture(event.pointerId);
    hideSkim();
    transport.pause();
    const clip = sequence.primary[index];
    const take = clip.takes[clip.active];
    const handle = event.target.closest('.clip-handle');
    const edge = handle ? handle.dataset.edge : null;
    gesture = {
      kind: edge ? 'trim' : 'press',
      id,
      index,
      node,
      edge,
      take,
      startX: event.clientX,
      sourceFrames: media.frames(take.media_id),
      range: { source_in: take.source_in, source_out: take.source_out },
      boundary: null,
    };
    select(id);
    node.focus({ preventScroll: true });
    if (edge) {
      node.classList.add('is-trimming');
      handle.classList.add('is-active');
      onDragMove(event);
    }
  });

  function onDragMove(event) {
    if (!gesture || gesture.kind === 'scrub') return;
    if (gesture.laneClipId) {
      onLaneDragMove(event);
      return;
    }
    const sequence = getSequence();
    const dx = event.clientX - gesture.startX;
    if (gesture.kind === 'press' && Math.abs(dx) >= DRAG_THRESHOLD_PX) {
      gesture.kind = 'move';
      gesture.node.classList.add('is-dragging');
    }
    if (gesture.kind === 'move') {
      gesture.node.style.transform = `translateX(${dx}px)`;
      gesture.boundary = boundaryAt(sequence, frameAtPointer(event));
      marker.hidden = false;
      marker.style.transform = `translateX(${frameX(boundaryFrame(sequence, gesture.boundary)) - 1}px)`;
      return;
    }
    if (gesture.kind === 'trim') {
      const delta = pxToBoundary(dx, pxPerFrame);
      const range = trimRange(gesture.take, gesture.edge, delta, gesture.sourceFrames);
      gesture.range = range;
      render({ [gesture.id]: range });
      const length = range.source_out - range.source_in;
      const change = length - (gesture.take.source_out - gesture.take.source_in);
      const readout = gesture.node.querySelector('.clip-readout');
      readout.hidden = false;
      readout.textContent = `${change > 0 ? '+' : ''}${change}f · ${formatTimecode(length, sequence.rate)}`;
      // Show the frame at the edge being trimmed.
      transport.previewMedia(gesture.take.media_id, gesture.edge === 'in' ? range.source_in : range.source_out - 1);
    }
  }

  function finishDrag(cancelled) {
    if (!gesture || gesture.kind === 'scrub') return;
    if (gesture.laneClipId) {
      finishLaneDrag(cancelled);
      return;
    }
    const done = gesture;
    gesture = null;
    done.node.classList.remove('is-dragging', 'is-trimming');
    done.node.style.transform = '';
    done.node.querySelectorAll('.clip-handle').forEach((h) => h.classList.remove('is-active'));
    done.node.querySelector('.clip-readout').hidden = true;
    marker.hidden = true;
    transport.endPreview();
    if (cancelled) {
      render();
      return;
    }
    if (done.kind === 'move' && done.boundary !== null) {
      const index = moveIndex(done.index, done.boundary);
      if (index !== null) edit([{ op: 'move_clip', clip_id: done.id, index }], 'Move clip').then(() => render());
      return;
    }
    if (done.kind === 'trim') {
      const { source_in, source_out } = done.range;
      if (source_in !== done.take.source_in || source_out !== done.take.source_out) {
        edit([{ op: 'trim_clip', clip_id: done.id, source_in, source_out }], 'Trim clip').then(() => render());
      } else {
        render();
      }
    }
  }

  for (const surface of [track, lanesBox]) {
    surface.addEventListener('pointerup', () => finishDrag(false));
    surface.addEventListener('pointercancel', () => finishDrag(true));
    // pointerup comes first and ends the gesture; losing capture before it
    // (the window lost focus, say) cancels the drag rather than committing it.
    surface.addEventListener('lostpointercapture', () => finishDrag(true));
  }

  // ---- keyboard on a focused clip ----------------------------------------------------------

  function onClipKey(event) {
    const sequence = getSequence();
    const id = event.currentTarget.dataset.clipId;
    const index = clipIndex(sequence, id);
    if (index < 0 || event.metaKey || event.ctrlKey) return;
    const clip = sequence.primary[index];
    const take = clip.takes[clip.active];
    let handled = true;
    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && event.altKey) {
      const target = index + (event.key === 'ArrowLeft' ? -1 : 1);
      if (target >= 0 && target < sequence.primary.length) edit([{ op: 'move_clip', clip_id: id, index: target }], 'Move clip');
    } else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !event.shiftKey) {
      const target = sequence.primary[index + (event.key === 'ArrowLeft' ? -1 : 1)];
      if (target) {
        select(target.id);
        nodes.get(target.id)?.focus();
        const item = layout(sequence)[clipIndex(sequence, target.id)];
        keepVisible(item.start);
      }
    } else if (event.code === 'Comma' || event.code === 'Period') {
      const delta = event.code === 'Comma' ? -1 : 1;
      const range = trimRange(take, event.shiftKey ? 'in' : 'out', delta, media.frames(take.media_id));
      if (range.source_in !== take.source_in || range.source_out !== take.source_out) {
        edit([{ op: 'trim_clip', clip_id: id, ...range }], 'Trim clip');
      }
    } else if (event.key === 'Enter') {
      transport.seek(layout(sequence)[index].start);
    } else {
      handled = false;
    }
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  new ResizeObserver(() => {
    if (fitted) render();
    else drawRuler();
  }).observe(scroll);

  return {
    render,
    updateSelection: () => updateSelection(),
    zoomIn: () => {
      fitted = false;
      setScale(pxPerFrame * 1.5);
    },
    zoomOut: () => {
      fitted = false;
      setScale(pxPerFrame / 1.5);
    },
    zoomFit: () => {
      fitted = true;
      setScale(fitScale(), 0);
      scroll.scrollLeft = 0;
    },
    setSkimming(on) {
      skimming = on;
      if (!on) hideSkim();
    },
    get skimming() {
      return skimming;
    },
    setSnapping(on) {
      snapping = on;
    },
    get snapping() {
      return snapping;
    },
    focusSelected() {
      const id = getSelected();
      if (id && nodes.has(id)) nodes.get(id).focus();
      else if (id && laneNodes.has(id)) laneNodes.get(id).focus();
    },
    cancelGesture() {
      finishDrag(true);
    },
  };
}
