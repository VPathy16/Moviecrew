// Sound on the timeline: three rows under the picture (music, dialogue,
// effects), the film's sound files in the Media panel, an inspector for the
// selected sound, and playback of all of it in step with the picture.
//
// The server already owns lanes and mixes them into the export; every control
// here sends one of its lane commands and redraws from what comes back.

import { formatSeconds, formatTimecode, duration, gainToLinear, layout, proxyFrameCount } from './model.js';

const KINDS = {
  music: { name: 'Music', add: 'Add as music', gain: -10 },
  dialogue: { name: 'Dialogue', add: 'Add as dialogue', gain: 0 },
  effects: { name: 'Effects', add: 'Add as an effect', gain: 0 },
};
const DRAG_THRESHOLD_PX = 4;
const DRIFT_S = 0.25;
const GAIN_MIN = -60;
const GAIN_MAX = 12;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export const SOUND_KINDS = Object.keys(KINDS);

export function createSound({ project, elements, transport, getScale, getSequence, edit, setStatus, newId, onSelect, onChange }) {
  const base = `/api/projects/${encodeURIComponent(project)}`;
  const { lanes, list, empty, upload, file, addButtons, inspector } = elements;
  let items = []; // the film's sound files
  let chosen = null; // the one picked in the Media panel
  let selected = null; // the lane clip picked on the timeline
  let drag = null;
  const rows = Object.fromEntries(SOUND_KINDS.map((kind) => [kind, lanes.querySelector(`[data-kind="${kind}"]`)]));
  const nodes = new Map(); // lane clip id -> element
  const players = new Map(); // lane clip id -> Audio
  const audition = new Audio();
  audition.preload = 'none';

  const nameOf = (mediaId) => items.find((item) => item.id === mediaId)?.name || 'Sound';
  const seconds = (frames) => {
    const { num, den } = getSequence().rate;
    return (frames * den) / num;
  };
  const toFrames = (s) => {
    const { num, den } = getSequence().rate;
    return Math.max(0, Math.round((s * num) / den));
  };

  // Every lane clip with where it sits on the timeline.
  function placed(sequence = getSequence()) {
    if (!sequence) return [];
    const starts = new Map(layout(sequence).map((item) => [item.id, item.start]));
    const result = [];
    for (const lane of sequence.lanes || []) {
      if (!KINDS[lane.kind]) continue;
      for (const clip of lane.clips) {
        const start = (clip.anchor_id ? starts.get(clip.anchor_id) ?? 0 : 0) + clip.offset;
        result.push({ clip, lane, start, length: clip.source_out - clip.source_in });
      }
    }
    return result;
  }

  const find = (id) => placed().find((entry) => entry.clip.id === id) ?? null;

  // Music stays where it is put; dialogue and effects belong to the shot
  // under them and move with it when the cut changes.
  function position(kind, start) {
    if (kind !== 'music') {
      const under = layout(getSequence()).find((item) => start >= item.start && start < item.end);
      if (under) return { anchor_id: under.id, offset: start - under.start };
    }
    return { anchor_id: null, offset: start };
  }

  // ---- the Media panel ---------------------------------------------------------------

  function renderList() {
    list.replaceChildren();
    if (chosen && !items.some((item) => item.id === chosen)) chosen = null;
    if (!chosen && items.length) chosen = items[0].id;
    empty.hidden = items.length > 0;
    for (const item of items) {
      const li = el('li', 'sound-item');
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', item.id === chosen ? 'true' : 'false');
      li.tabIndex = item.id === chosen ? 0 : -1;
      const play = el('button', 'sound-play', '▶');
      play.type = 'button';
      play.setAttribute('aria-label', `Listen to ${item.name}`);
      play.addEventListener('click', (event) => {
        event.stopPropagation();
        const url = `${base}/film-media/${encodeURIComponent(item.id)}`;
        if (!audition.paused && audition.dataset.id === item.id) {
          audition.pause();
          return;
        }
        audition.dataset.id = item.id;
        audition.src = url;
        audition.play().catch(() => setStatus('That sound could not be played.', 'error'));
      });
      const meta = el('div', 'browser-meta');
      meta.append(el('span', 'browser-name', item.name), el('span', 'browser-detail', formatSeconds(item.duration_s)));
      li.append(play, meta);
      li.title = item.name;
      const choose = () => {
        chosen = item.id;
        renderList();
      };
      li.addEventListener('click', choose);
      li.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          choose();
        }
      });
      list.append(li);
    }
    for (const button of Object.values(addButtons)) button.disabled = !chosen;
  }

  async function load() {
    try {
      const response = await fetch(`${base}/audio`);
      const body = await response.json();
      items = response.ok ? body.items || [] : [];
    } catch {
      items = [];
    }
    renderList();
    render();
  }

  upload.addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const picked = file.files[0];
    file.value = '';
    if (!picked) return;
    upload.disabled = true;
    setStatus(`Uploading ${picked.name}…`);
    try {
      const response = await fetch(`${base}/audio?name=${encodeURIComponent(picked.name.replace(/\.[^.]+$/, ''))}`, {
        method: 'POST',
        headers: { 'Content-Type': picked.type || 'application/octet-stream' },
        body: picked,
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error((body && typeof body.detail === 'string' && body.detail) || 'That file could not be added.');
      chosen = body.id;
      await load();
      setStatus(`${body.name} is ready. Put the playhead where it should start, then add it.`);
    } catch (error) {
      setStatus(error.message, 'error');
    } finally {
      upload.disabled = false;
    }
  });

  async function add(kind) {
    const sequence = getSequence();
    const item = items.find((entry) => entry.id === chosen);
    if (!sequence || !item) return;
    const start = transport.playhead;
    if (!sequence.primary.length || start >= duration(sequence)) {
      setStatus('Put the playhead inside the film first; sound past the last shot is not heard.', 'warning');
      return;
    }
    const commands = [];
    let lane = (sequence.lanes || []).find((entry) => entry.kind === kind);
    if (!lane) {
      lane = { id: newId(), kind, name: KINDS[kind].name, clips: [] };
      commands.push({ op: 'add_lane', lane });
    }
    const id = newId();
    commands.push({
      op: 'add_lane_clip',
      lane_id: lane.id,
      clip: {
        id, media_id: item.id, source_in: 0, source_out: proxyFrameCount(item.duration_s, sequence.rate),
        ...position(kind, start), gain_db: KINDS[kind].gain, fade_in: 0, fade_out: 0, mute: false,
      },
    });
    const outcome = await edit(commands, KINDS[kind].add);
    if (outcome.ok) select(id);
  }
  for (const [kind, button] of Object.entries(addButtons)) button.addEventListener('click', () => add(kind));

  // ---- the timeline rows ---------------------------------------------------------------

  function place(node, start, length) {
    const scale = getScale();
    node.style.left = `${start * scale}px`;
    node.style.width = `${Math.max(4, length * scale)}px`;
  }

  function clipNode(id) {
    let node = nodes.get(id);
    if (node) return node;
    node = el('div', 'sound-clip');
    node.dataset.soundId = id;
    node.tabIndex = 0;
    node.setAttribute('role', 'option');
    const handleIn = el('div', 'sound-handle in');
    handleIn.dataset.edge = 'in';
    const handleOut = el('div', 'sound-handle out');
    handleOut.dataset.edge = 'out';
    node.append(el('span', 'sound-name'), handleIn, handleOut);
    node.addEventListener('pointerdown', onPointerDown);
    node.addEventListener('focus', () => select(id));
    node.addEventListener('keydown', (event) => {
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        event.stopPropagation();
        deleteSelected();
      }
    });
    nodes.set(id, node);
    return node;
  }

  function render() {
    const sequence = getSequence();
    if (!sequence) return;
    const total = duration(sequence);
    const seen = new Set();
    for (const entry of placed(sequence)) {
      const { clip, lane, start, length } = entry;
      seen.add(clip.id);
      const node = clipNode(clip.id);
      if (node.parentElement !== rows[lane.kind]) rows[lane.kind].append(node);
      if (!drag || drag.id !== clip.id) place(node, start, length);
      const name = nameOf(clip.media_id);
      node.querySelector('.sound-name').textContent = name;
      node.classList.toggle('is-selected', clip.id === selected);
      node.classList.toggle('is-muted', clip.mute);
      node.classList.toggle('is-late', start >= total);
      node.setAttribute('aria-selected', clip.id === selected ? 'true' : 'false');
      node.setAttribute('aria-label', `${KINDS[lane.kind].name}: ${name}, starts at ${seconds(start).toFixed(1)} seconds, ${seconds(length).toFixed(1)} seconds long${clip.mute ? ', muted' : ''}`);
    }
    for (const [id, node] of nodes) {
      if (seen.has(id)) continue;
      node.remove();
      nodes.delete(id);
      players.get(id)?.pause();
      players.delete(id);
    }
    if (selected && !seen.has(selected)) selected = null;
    renderInspector();
    onChange();
    sync();
  }

  function select(id) {
    if (selected === id) return;
    selected = id;
    if (id) onSelect();
    onChange();
    for (const [key, node] of nodes) {
      node.classList.toggle('is-selected', key === id);
      node.setAttribute('aria-selected', key === id ? 'true' : 'false');
    }
    renderInspector();
  }

  // ---- dragging: move, or trim from either end ------------------------------------------

  function onPointerDown(event) {
    if (event.button !== 0) return;
    const node = event.currentTarget;
    const entry = find(node.dataset.soundId);
    if (!entry) return;
    select(entry.clip.id);
    const item = items.find((candidate) => candidate.id === entry.clip.media_id);
    drag = {
      id: entry.clip.id, node, kind: entry.lane.kind, edge: event.target.dataset.edge || 'move', x: event.clientX, moved: false,
      start: entry.start, sourceIn: entry.clip.source_in, sourceOut: entry.clip.source_out,
      mediaFrames: item ? proxyFrameCount(item.duration_s, getSequence().rate) : entry.clip.source_out,
      next: null,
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
    let { start, sourceIn, sourceOut } = drag;
    if (drag.edge === 'in') {
      const shift = Math.min(Math.max(by, -drag.sourceIn, -drag.start), drag.sourceOut - drag.sourceIn - 1);
      start += shift;
      sourceIn += shift;
    } else if (drag.edge === 'out') {
      sourceOut = Math.min(Math.max(drag.sourceOut + by, drag.sourceIn + 1), drag.mediaFrames);
    } else {
      start = Math.max(0, drag.start + by);
    }
    drag.next = { start, sourceIn, sourceOut };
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
    const move = { op: 'move_lane_clip', lane_clip_id: done.id, ...position(done.kind, next.start) };
    const trim = { op: 'trim_lane_clip', lane_clip_id: done.id, source_in: next.sourceIn, source_out: next.sourceOut };
    let commands = [move];
    let label = 'Move sound';
    if (done.edge === 'out') {
      commands = [trim];
      label = 'Trim sound';
    } else if (done.edge === 'in') {
      // Growing leftwards: move first so the longer clip never overlaps its neighbour mid-change.
      commands = next.start < done.start ? [move, trim] : [trim, move];
      label = 'Trim sound';
    }
    const outcome = await edit(commands, label);
    if (!outcome.ok) render();
  }

  // ---- inspector -------------------------------------------------------------------------

  function renderInspector() {
    const entry = selected ? find(selected) : null;
    inspector.hidden = !entry;
    inspector.replaceChildren();
    if (!entry) return;
    const sequence = getSequence();
    const { clip, lane, start, length } = entry;
    const total = duration(sequence);
    inspector.append(el('h3', '', nameOf(clip.media_id)));
    const facts = el('dl', 'facts');
    const fact = (label, value) => facts.append(el('dt', '', label), el('dd', '', value));
    fact('Row', KINDS[lane.kind].name);
    fact('Starts', formatTimecode(start, sequence.rate));
    fact('Length', `${seconds(length).toFixed(1)} s`);
    fact('Follows', clip.anchor_id ? 'The shot under it' : 'The film’s start');
    inspector.append(facts);

    inspector.append(el('h4', '', 'Volume'));
    const mute = el('label', 'check');
    const muteBox = el('input');
    muteBox.type = 'checkbox';
    muteBox.checked = clip.mute;
    muteBox.addEventListener('change', () => edit([{ op: 'set_lane_clip_mute', lane_clip_id: clip.id, mute: muteBox.checked }], muteBox.checked ? 'Mute sound' : 'Unmute sound'));
    mute.append(muteBox, ' Mute this sound');
    const volume = el('div', 'sound-volume');
    const slider = el('input');
    slider.type = 'range';
    slider.min = GAIN_MIN;
    slider.max = GAIN_MAX;
    slider.step = 1;
    slider.value = clip.gain_db;
    slider.setAttribute('aria-label', 'Volume in decibels');
    const readout = el('output', '', `${clip.gain_db > 0 ? '+' : ''}${clip.gain_db} dB`);
    slider.addEventListener('input', () => {
      readout.textContent = `${Number(slider.value) > 0 ? '+' : ''}${slider.value} dB`;
    });
    slider.addEventListener('change', () => edit([{ op: 'set_lane_clip_gain', lane_clip_id: clip.id, gain_db: Number(slider.value) }], 'Change sound volume'));
    volume.append(slider, readout);
    inspector.append(mute, volume);

    inspector.append(el('h4', '', 'Fades'));
    const fades = el('div', 'sound-fades');
    const fadeField = (label, frames) => {
      const wrap = el('label', '', label);
      const input = el('input');
      input.type = 'number';
      input.min = 0;
      input.step = 0.1;
      input.value = seconds(frames).toFixed(1);
      wrap.append(input, ' s');
      fades.append(wrap);
      return input;
    };
    const fadeIn = fadeField('In ', clip.fade_in);
    const fadeOut = fadeField('Out ', clip.fade_out);
    const sendFades = () => edit([{ op: 'set_lane_clip_fades', lane_clip_id: clip.id, fade_in: toFrames(Number(fadeIn.value) || 0), fade_out: toFrames(Number(fadeOut.value) || 0) }], 'Change fades');
    fadeIn.addEventListener('change', sendFades);
    fadeOut.addEventListener('change', sendFades);
    inspector.append(fades);

    const actions = el('div', 'sound-actions');
    if (start < total && start + length > total) {
      const fit = el('button', '', 'End with the film');
      fit.type = 'button';
      fit.title = 'Trim this sound so it stops on the last frame, with a short fade';
      fit.addEventListener('click', () => {
        const kept = total - start;
        const fade = Math.min(toFrames(1.5), Math.max(0, kept - clip.fade_in));
        edit([
          { op: 'set_lane_clip_fades', lane_clip_id: clip.id, fade_in: Math.min(clip.fade_in, kept), fade_out: 0 },
          { op: 'trim_lane_clip', lane_clip_id: clip.id, source_in: clip.source_in, source_out: clip.source_in + kept },
          { op: 'set_lane_clip_fades', lane_clip_id: clip.id, fade_in: Math.min(clip.fade_in, kept), fade_out: fade },
        ], 'End sound with the film');
      });
      actions.append(fit);
    }
    const remove = el('button', 'danger', 'Remove from the film');
    remove.type = 'button';
    remove.addEventListener('click', deleteSelected);
    actions.append(remove);
    inspector.append(actions);
  }

  async function deleteSelected() {
    if (!selected) return false;
    await edit([{ op: 'remove_lane_clip', lane_clip_id: selected }], 'Remove sound');
    return true;
  }

  // ---- playback ----------------------------------------------------------------------------

  function player(clip) {
    let audio = players.get(clip.id);
    const url = `${base}/film-media/${encodeURIComponent(clip.media_id)}`;
    if (!audio) {
      audio = new Audio();
      audio.preload = 'auto';
      players.set(clip.id, audio);
    }
    if (audio.dataset.url !== url) {
      audio.dataset.url = url;
      audio.src = url;
    }
    return audio;
  }

  // Start, stop and level every sound for where the playhead is now.
  function sync() {
    const sequence = getSequence();
    if (!sequence) return;
    const playing = transport.speed === 1;
    const at = transport.playhead;
    const total = duration(sequence);
    for (const { clip, start, length } of placed(sequence)) {
      const audio = player(clip);
      const inside = playing && !clip.mute && at >= start && at < start + length && at < total;
      if (!inside) {
        if (!audio.paused) audio.pause();
        continue;
      }
      const into = at - start;
      let level = gainToLinear(clip.gain_db || 0);
      if (clip.fade_in) level *= Math.min(1, (into + 1) / clip.fade_in);
      if (clip.fade_out) level *= Math.min(1, (length - into) / clip.fade_out);
      audio.volume = Math.max(0, Math.min(1, level));
      const wanted = seconds(clip.source_in + into);
      if (audio.paused) {
        audio.currentTime = wanted;
        audio.play().catch(() => {});
      } else if (Math.abs(audio.currentTime - wanted) > DRIFT_S) {
        audio.currentTime = wanted;
      }
    }
  }
  transport.on('state', sync);
  transport.on('playhead', sync);

  return {
    load,
    render,
    deleteSelected,
    clearSelection: () => select(null),
    get selected() {
      return selected;
    },
  };
}
