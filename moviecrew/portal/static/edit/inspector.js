// The inspector for the selected clip: its takes (choose, remove), mute,
// volume and where it sits. Every control sends a command; the panel is
// redrawn from the sequence the server returns.

import { clipIndex, formatTimecode, layout, takeLength } from './model.js';
import { paintThumb } from './media.js';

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
      body.append(el('p', 'empty', 'Select a clip in the timeline to see its takes, sound and length.'));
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

    const volumeRow = el('div', 'sound-row');
    const volumeId = `volume-${index}`;
    const volumeLabel = el('label', null, 'Volume');
    volumeLabel.htmlFor = volumeId;
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = '-30';
    slider.max = '12';
    slider.step = '0.5';
    slider.value = String(Math.min(12, Math.max(-30, clip.gain_db)));
    slider.setAttribute('aria-label', 'Volume in decibels');
    const number = document.createElement('input');
    number.type = 'number';
    number.id = volumeId;
    number.min = String(GAIN_MIN);
    number.max = String(GAIN_MAX);
    number.step = '0.5';
    number.value = String(clip.gain_db);
    const unit = el('span', 'muted', 'dB');
    const commit = (value) => {
      const gain = Math.round(Math.min(GAIN_MAX, Math.max(GAIN_MIN, Number(value))) * 10) / 10;
      if (!Number.isFinite(gain) || gain === clip.gain_db) {
        number.value = String(clip.gain_db);
        return;
      }
      edit([{ op: 'set_clip_gain', clip_id: clip.id, gain_db: gain }], 'Change volume');
    };
    slider.addEventListener('input', () => {
      number.value = slider.value;
    });
    slider.addEventListener('change', () => commit(slider.value));
    number.addEventListener('change', () => commit(number.value));
    volumeRow.append(volumeLabel, slider, number, unit);
    body.append(volumeRow);
    if (clip.mute) body.append(el('p', 'muted small', 'Muted: the volume applies when the clip is unmuted.'));
  }

  return { render };
}
