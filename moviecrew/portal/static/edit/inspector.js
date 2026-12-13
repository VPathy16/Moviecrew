// The inspector for the selected clip: its takes (choose, remove), mute,
// volume and where it sits. Every control sends a command; the panel is
// redrawn from the sequence the server returns.

import { clipIndex, formatTimecode, framesToSeconds, layout, secondsToFrames, takeLength } from './model.js';
import { paintThumb } from './media.js';
import { AUDIO_LANE_KINDS, anchorStarts, findLaneClip, laneClipStart, placeLaneClipCommands } from './lanes.js';

const GAIN_MIN = -96;
const GAIN_MAX = 24;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function createInspector({ body, media, labels, getSequence, getSelected, edit }) {
  function render() {
    body.replaceChildren();
    const sequence = getSequence();
    const id = getSelected();
    const index = sequence && id ? clipIndex(sequence, id) : -1;
    if (index < 0) {
      const found = sequence && id ? findLaneClip(sequence, id) : null;
      if (found) renderLaneClip(sequence, found);
      else body.append(el('p', 'empty', 'Select a clip in the timeline to see its takes, sound and length.'));
      return;
    }
    const clip = sequence.primary[index];
    const item = layout(sequence)[index];
    const rate = sequence.rate;
    const active = clip.takes[clip.active];

    body.append(el('h3', null, labels().get(active.media_id).long));
    const facts = el('dl', 'facts');
    const fact = (term, value) => facts.append(el('dt', null, term), el('dd', null, value));
    fact('Clip', `${index + 1} of ${sequence.primary.length}`);
    fact('Starts', formatTimecode(item.start, rate));
    fact('Length', formatTimecode(item.length, rate));
    fact('Source', `${formatTimecode(active.source_in, rate)} – ${formatTimecode(active.source_out, rate)}`);
    body.append(facts);

    // ---- takes ----
    body.append(el('h4', null, clip.takes.length > 1 ? `Takes (${clip.takes.length})` : 'Take'));
    const list = el('ol', 'takes');
    list.setAttribute('aria-label', 'Takes');
    clip.takes.forEach((take, takeIndex) => {
      const isActive = takeIndex === clip.active;
      const li = el('li', `take${isActive ? ' is-active' : ''}`);
      const box = el('div', 'thumb-box');
      paintThumb(box, media.filmstrip(take.media_id), 36);
      const name = el('span', 'take-name', `${takeIndex + 1}. ${labels().get(take.media_id).short}`);
      const detail = el('span', 'take-detail', `${formatTimecode(takeLength(take), rate)} long`);
      li.append(box, name, detail);
      const actions = el('div', 'take-actions');
      if (isActive) {
        actions.append(el('span', 'badge', 'Active'));
      } else {
        const use = el('button', null, 'Use this take');
        use.type = 'button';
        use.setAttribute('aria-label', `Use take ${takeIndex + 1}`);
        use.addEventListener('click', () => edit([{ op: 'select_take', clip_id: clip.id, index: takeIndex }], 'Choose take'));
        actions.append(use);
      }
      const remove = el('button', null, 'Remove');
      remove.type = 'button';
      remove.setAttribute('aria-label', `Remove take ${takeIndex + 1}`);
      remove.disabled = clip.takes.length < 2;
      remove.title = clip.takes.length < 2 ? 'A clip keeps at least one take; delete the clip instead.' : '';
      remove.addEventListener('click', () => edit([{ op: 'remove_take', clip_id: clip.id, index: takeIndex }], 'Remove take'));
      actions.append(remove);
      li.append(actions);
      list.append(li);
    });
    body.append(list);
    if (clip.takes.length > 1) body.append(el('p', 'muted small', 'Press Y to try the next take. Changing take changes the clip’s length; the rest of the film moves to follow.'));

    // ---- sound ----
    body.append(el('h4', null, 'Sound'));
    const muteRow = el('label', 'sound-row');
    const mute = document.createElement('input');
    mute.type = 'checkbox';
    mute.checked = clip.mute;
    mute.addEventListener('change', () => edit([{ op: 'set_clip_mute', clip_id: clip.id, mute: mute.checked }], mute.checked ? 'Mute clip' : 'Unmute clip'));
    muteRow.append(mute, document.createTextNode('Mute this clip'));
    body.append(muteRow);

    body.append(volumeControl(clip.gain_db, `volume-${index}`, (gain) => edit([{ op: 'set_clip_gain', clip_id: clip.id, gain_db: gain }], 'Change volume')));
    if (clip.mute) body.append(el('p', 'muted small', 'Muted: the volume applies when the clip is unmuted.'));
  }

  // A volume slider and number box; `commit(gain)` runs when the value settles on something new.
  function volumeControl(current, volumeId, commitGain) {
    const volumeRow = el('div', 'sound-row');
    const volumeLabel = el('label', null, 'Volume');
    volumeLabel.htmlFor = volumeId;
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = '-30';
    slider.max = '12';
    slider.step = '0.5';
    slider.value = String(Math.min(12, Math.max(-30, current)));
    slider.setAttribute('aria-label', 'Volume in decibels');
    const number = document.createElement('input');
    number.type = 'number';
    number.id = volumeId;
    number.min = String(GAIN_MIN);
    number.max = String(GAIN_MAX);
    number.step = '0.5';
    number.value = String(current);
    const unit = el('span', 'muted', 'dB');
    const commit = (value) => {
      const gain = Math.round(Math.min(GAIN_MAX, Math.max(GAIN_MIN, Number(value))) * 10) / 10;
      if (!Number.isFinite(gain) || gain === current) {
        number.value = String(current);
        return;
      }
      commitGain(gain);
    };
    slider.addEventListener('input', () => {
      number.value = slider.value;
    });
    slider.addEventListener('change', () => commit(slider.value));
    number.addEventListener('change', () => commit(number.value));
    volumeRow.append(volumeLabel, slider, number, unit);
    return volumeRow;
  }

  // ---- a clip in a lane ----
  function renderLaneClip(sequence, { lane, clip }) {
    const rate = sequence.rate;
    const start = laneClipStart(anchorStarts(sequence), clip);
    const length = clip.source_out - clip.source_in;
    const items = layout(sequence);
    const anchor = clip.anchor_id ? items.find((item) => item.id === clip.anchor_id) : null;
    body.append(el('h3', null, labels().get(clip.media_id).long));
    const facts = el('dl', 'facts');
    const fact = (term, value) => facts.append(el('dt', null, term), el('dd', null, value));
    fact('Lane', lane.name);
    fact('Connected', anchor ? `to clip ${anchor.index + 1}, ${clip.offset >= 0 ? '+' : '−'}${formatTimecode(Math.abs(clip.offset), rate)}` : 'to the film start');
    fact('Starts', formatTimecode(start, rate));
    fact('Length', formatTimecode(length, rate));
    fact('Source', `${formatTimecode(clip.source_in, rate)} – ${formatTimecode(clip.source_out, rate)}`);
    body.append(facts);
    body.append(el('p', 'muted small', anchor ? 'It moves with the clip it is connected to. Drag it to connect it somewhere else.' : 'It stays at this time in the film. Drag it over a clip to connect it.'));

    const audioLanes = sequence.lanes.filter((l) => AUDIO_LANE_KINDS.includes(l.kind));
    if (audioLanes.length > 1) {
      const row = el('label', 'sound-row');
      row.append(document.createTextNode('Lane '));
      const choose = document.createElement('select');
      for (const option of audioLanes) choose.append(new Option(option.name, option.id, false, option.id === lane.id));
      choose.addEventListener('change', () => {
        const commands = placeLaneClipCommands(sequence, clip.id, { start, laneId: choose.value });
        if (commands) edit(commands, 'Move to lane');
      });
      row.append(choose);
      body.append(row);
    }

    body.append(el('h4', null, 'Sound'));
    const muteRow = el('label', 'sound-row');
    const mute = document.createElement('input');
    mute.type = 'checkbox';
    mute.checked = clip.mute;
    mute.addEventListener('change', () => edit([{ op: 'set_lane_clip_mute', lane_clip_id: clip.id, mute: mute.checked }], mute.checked ? 'Mute connected clip' : 'Unmute connected clip'));
    muteRow.append(mute, document.createTextNode('Mute this clip'));
    body.append(muteRow);
    body.append(volumeControl(clip.gain_db, `lane-volume-${clip.id}`, (gain) => edit([{ op: 'set_lane_clip_gain', lane_clip_id: clip.id, gain_db: gain }], 'Change volume')));

    body.append(el('h4', null, 'Fades'));
    const seconds = (frames) => framesToSeconds(frames, rate).toFixed(2);
    const fadeRow = (title, key) => {
      const row = el('label', 'sound-row');
      row.append(document.createTextNode(title));
      const input = document.createElement('input');
      input.type = 'number';
      input.min = '0';
      input.step = '0.1';
      input.max = seconds(length);
      input.value = seconds(clip[key]);
      input.addEventListener('change', () => {
        const frames = Math.max(0, secondsToFrames(Number(input.value) || 0, rate));
        const fades = { fade_in: clip.fade_in, fade_out: clip.fade_out, [key]: frames };
        const other = key === 'fade_in' ? 'fade_out' : 'fade_in';
        fades[key] = Math.min(frames, length - fades[other]);
        if (fades[key] === clip[key]) {
          input.value = seconds(clip[key]);
          return;
        }
        edit([{ op: 'set_lane_clip_fades', lane_clip_id: clip.id, ...fades }], 'Change fade');
      });
      row.append(input, el('span', 'muted', 's'));
      return row;
    };
    body.append(fadeRow('Fade in ', 'fade_in'), fadeRow('Fade out ', 'fade_out'));

    const remove = el('button', 'danger-button', 'Delete from the timeline');
    remove.type = 'button';
    remove.addEventListener('click', () => edit([{ op: 'remove_lane_clip', lane_clip_id: clip.id }], 'Delete connected clip'));
    body.append(remove);
  }

  return { render };
}
