// Make a character from a frame: park on a frame, draw a box around someone in
// it, name them, and the server crops them out of the original video and adds
// them to the film's cast with a character sheet drawn from the crop
// (portal/frame_character.py). The new character can then be ticked in New
// clip and in Extend's "Keep faces on model".
import { activeTake, clipAt, frameToMediaTime, layout } from './model.js';

const money = (usd) => (usd < 0.01 ? 'under a cent' : `$${usd.toFixed(2)}`);

export function createCharacterFromFrame({ project, elements: d, transport, media, getSequence, setStatus, onMade }) {
  const base = `/api/projects/${encodeURIComponent(project)}`;
  const modelKey = 'moviecrew-frame-character-model';
  let current = null; // {mediaId, timeS}
  let box = null; // {x, y, w, h} as fractions of the frame
  let still = null;
  let drag = null;
  let models = null;
  let priced = 0; // ignores an estimate that comes back after the model changed
  let busy = false;

  async function call(path, body) {
    const response = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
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

  function note(text, tone = '') {
    d.note.textContent = text;
    if (tone) d.note.dataset.tone = tone;
    else delete d.note.dataset.tone;
  }

  function validate() {
    d.submit.disabled = busy || !current || !box || !d.name.value.trim();
  }

  // ---- the frame and the box ------------------------------------------------------

  function draw() {
    const canvas = d.canvas;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (still) ctx.drawImage(still, 0, 0, canvas.width, canvas.height);
    if (!box) {
      d.boxText.textContent = 'Drag a box around the person: head to feet if you can, or head and shoulders.';
      return;
    }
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
    d.boxText.textContent = 'This person becomes the character. Drag again to draw another box.';
  }

  // The frame under the playhead, from the shot's editing proxy (or its original file).
  function loadStill(mediaId, timeS) {
    still = null;
    draw();
    const video = document.createElement('video');
    video.muted = true;
    video.preload = 'auto';
    video.playsInline = true;
    video.addEventListener('loadeddata', () => {
      video.currentTime = timeS;
    }, { once: true });
    video.addEventListener('seeked', () => {
      if (!video.videoWidth) return;
      const frame = document.createElement('canvas');
      frame.width = video.videoWidth;
      frame.height = video.videoHeight;
      frame.getContext('2d').drawImage(video, 0, 0);
      still = frame;
      d.canvas.height = Math.round((d.canvas.width * frame.height) / frame.width);
      d.canvas.style.aspectRatio = `${frame.width} / ${frame.height}`;
      draw();
      video.removeAttribute('src');
      video.load();
    }, { once: true });
    video.src = media.resolveSource(mediaId) ?? `${base}/film-media/${encodeURIComponent(mediaId)}`;
  }

  function point(event) {
    const rect = d.canvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
    };
  }

  d.canvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || busy) return;
    drag = point(event);
    d.canvas.setPointerCapture(event.pointerId);
  });
  d.canvas.addEventListener('pointermove', (event) => {
    if (!drag) return;
    const at = point(event);
    const w = Math.abs(at.x - drag.x);
    const h = Math.abs(at.y - drag.y);
    if (w >= 0.03 && h >= 0.03) {
      box = { x: Math.min(at.x, drag.x), y: Math.min(at.y, drag.y), w, h };
      draw();
      validate();
    }
  });
  const endDrag = () => {
    drag = null;
  };
  d.canvas.addEventListener('pointerup', endDrag);
  d.canvas.addEventListener('pointercancel', endDrag);
  // Arrow keys nudge the box, for keyboard users; with no box, any arrow makes one.
  d.canvas.tabIndex = 0;
  d.canvas.addEventListener('keydown', (event) => {
    const step = event.shiftKey ? 0.05 : 0.01;
    const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
    if (!move || busy) return;
    event.preventDefault();
    if (!box) box = { x: 0.35, y: 0.1, w: 0.3, h: 0.8 };
    else box = { ...box, x: Math.max(0, Math.min(1 - box.w, box.x + move[0])), y: Math.max(0, Math.min(1 - box.h, box.y + move[1])) };
    draw();
    validate();
  });

  function boxBody() {
    const round = (v) => Math.round(v * 1000) / 1000;
    const out = { x: round(box.x), y: round(box.y), w: round(box.w), h: round(box.h) };
    out.w = Math.min(out.w, round(1 - out.x));
    out.h = Math.min(out.h, round(1 - out.y));
    return out;
  }

  // ---- the model and its price ----------------------------------------------------

  async function loadModels() {
    if (models) return;
    const data = await call('/api/image-models');
    models = data.models || [];
    d.model.replaceChildren();
    const none = new Option('No sheet: keep only the picture from the film (free)', '');
    d.model.append(none);
    for (const model of models) {
      const takesImages = model.id === 'offline' || (model.architecture?.input_modalities || []).includes('image');
      if (!takesImages) continue;
      d.model.append(new Option(model.id === 'offline' ? 'Offline preview: a placeholder sheet (free)' : model.name || model.id, model.id));
    }
    const saved = localStorage.getItem(modelKey);
    d.model.value = [...d.model.options].some((option) => option.value === saved) ? saved : 'offline';
    if (data.error) setStatus(data.error, 'warning');
  }

  async function price() {
    const model = d.model.value;
    const mine = ++priced;
    if (!model) {
      note('Free. The picture from the film becomes the character’s reference; no sheet is drawn.');
      return;
    }
    note('Checking the price…');
    try {
      const estimate = await call(`${base}/frame-character/estimate`, { model });
      if (mine !== priced) return;
      if (model === 'offline') note(estimate.note);
      else if (estimate.estimated_cost_usd == null) note(`One sheet picture, paid through OpenRouter. ${estimate.note}`);
      else note(`One sheet picture: about ${money(estimate.estimated_cost_usd)}, paid through OpenRouter. ${estimate.note}`);
    } catch (error) {
      if (mine === priced) note(error.message, 'warning');
    }
  }

  d.model.addEventListener('change', () => {
    try {
      localStorage.setItem(modelKey, d.model.value);
    } catch {
      // Private windows may refuse storage; the choice still holds for now.
    }
    price();
  });
  d.name.addEventListener('input', validate);

  // ---- open, make, close ----------------------------------------------------------

  function reset() {
    busy = false;
    box = null;
    d.form.reset();
    d.result.hidden = true;
    d.resultImg.removeAttribute('src');
    d.cropImg.removeAttribute('src');
    d.frameBox.hidden = false;
    d.fields.hidden = false;
    d.submit.hidden = false;
    d.cancel.textContent = 'Cancel';
    note('');
  }

  async function open(clipId = null) {
    const sequence = getSequence();
    if (!sequence || !sequence.primary.length) {
      setStatus('Add a clip to the film first.', 'warning');
      return;
    }
    // The frame under the playhead; if a different clip was asked for, its middle frame.
    let hit = clipAt(sequence, transport.playhead);
    if (clipId && hit?.clip.id !== clipId) {
      const shot = layout(sequence).find((item) => item.id === clipId);
      if (shot) hit = { clip: shot.clip, sourceFrame: shot.take.source_in + Math.floor(shot.length / 2) };
    }
    const take = hit && activeTake(hit.clip);
    if (!take?.media_id) {
      setStatus('Park the playhead on a frame that shows the person first.', 'warning');
      return;
    }
    reset();
    current = { mediaId: take.media_id, timeS: frameToMediaTime(hit.sourceFrame, sequence.rate) };
    d.when.textContent = `Frame at ${current.timeS.toFixed(2)} s into this clip.`;
    d.dialog.showModal();
    loadStill(current.mediaId, current.timeS);
    validate();
    try {
      await loadModels();
      price();
    } catch (error) {
      note(error.message, 'warning');
    }
  }

  d.form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (d.submit.disabled) return;
    busy = true;
    validate();
    const model = d.model.value;
    note(model && model !== 'offline' ? 'Cutting the person out and drawing the sheet. A paid picture can take a minute…' : 'Cutting the person out of the frame…');
    try {
      const made = await call(`${base}/frame-character`, {
        video_id: current.mediaId, time_s: current.timeS, box: boxBody(),
        name: d.name.value.trim(), description: d.description.value.trim(), model,
      });
      const picture = (id) => `${base}/references/${encodeURIComponent(id)}`;
      d.cropImg.src = picture(made.crop_id);
      d.cropImg.alt = `${made.name}, as cut from the film`;
      d.sheetBox.hidden = !made.sheet_id;
      if (made.sheet_id) {
        d.resultImg.src = picture(made.sheet_id);
        d.resultImg.alt = `Character sheet for ${made.name}`;
        d.sheetCaption.textContent = model === 'offline' ? 'Character sheet (offline placeholder)' : 'Character sheet';
      }
      if (made.sheet_id) delete d.result.dataset.only;
      else d.result.dataset.only = '';
      d.result.hidden = false;
      d.frameBox.hidden = true;
      d.fields.hidden = true;
      d.submit.hidden = true;
      d.cancel.textContent = 'Done';
      if (made.error) note(made.error, 'warning');
      else note(`${made.name} is in the film’s cast. Tick them in New clip or in “Keep faces on model”. Change the sheet in the studio’s cast.`);
      setStatus(`Added ${made.name} to the cast.`);
      onMade?.(made);
    } catch (error) {
      note(error.message, 'error');
    } finally {
      busy = false;
      validate();
    }
  });

  d.resultImg.addEventListener('load', () => {
    if (d.resultImg.naturalWidth < 64) d.resultImg.dataset.tiny = '';
    else delete d.resultImg.dataset.tiny;
  });
  d.cancel.addEventListener('click', () => d.dialog.close());

  return { open };
}
