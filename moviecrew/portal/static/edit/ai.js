// "Make more with AI" for a clip on the timeline: extend it before or after,
// connect it to the next clip, regenerate it as a new take, expand its canvas
// or upscale it. "New clip" makes a fresh shot from the film's character
// references alone, with no start or end frame, and puts it after the
// selected clip (or at the end of the film). It can also copy the motion of a
// clip already on the timeline: the movement, timing and camera of that clip,
// performed by your characters. Each tool asks the server for a new video; nothing in the
// film changes until the result is ready and you choose to use it.
//
// The dialog and the tray markup live in index.html.

const POLL_MS = 3000;
// Matches MOTION_MAX_SECONDS on the server: longer clips are copied from their start.
const MOTION_MAX_SECONDS = 15;
const STOPPED = ['failed', 'uncertain', 'waiting'];
const $ = (id) => document.getElementById(id);

const TOOLS = {
  'extend-before': {
    icon: 'i-extend-before',
    title: 'Extend before',
    intro: 'Describe the action leading into this clip. The new clip goes from a picture you choose to this clip’s first frame.',
    placeholder: 'What happens just before this moment?',
    submit: 'Generate the lead-in',
    working: 'Extending before',
    use: 'Insert before the clip',
  },
  'extend-after': {
    icon: 'i-extend-after',
    title: 'Extend after',
    intro: 'Describe what happens next. The new clip starts on this clip’s last frame.',
    placeholder: 'What happens right after this moment?',
    submit: 'Generate what’s next',
    working: 'Extending after',
    use: 'Insert after the clip',
  },
  connect: {
    icon: 'i-link',
    title: 'Connect to the next clip',
    intro: 'Makes a bridge from this clip’s last frame to the next clip’s first frame.',
    placeholder: 'How do we get from the first picture to the second?',
    submit: 'Generate the bridge',
    working: 'Connecting clips',
    use: 'Insert between the clips',
  },
  regenerate: {
    icon: 'i-sparkles',
    title: 'Regenerate as a new take',
    intro: 'Makes this shot again from the same picture. The clip keeps its current take until you switch.',
    placeholder: 'Describe the shot',
    submit: 'Generate a new take',
    working: 'Regenerating',
    use: 'Use as the clip’s take',
  },
  expand: {
    icon: 'i-expand',
    title: 'Expand the canvas',
    intro: 'Paints new picture around this clip so it fills the film’s shape.',
    placeholder: 'What should the new edges show?',
    submit: 'Expand this clip',
    working: 'Expanding the canvas',
    use: 'Use as the clip’s take',
  },
  'new-clip': {
    icon: 'i-person',
    title: 'New clip from characters',
    intro: 'Makes a new shot from your character references and a description. No start or end frame: the model draws the whole shot. To copy a stunt or any movement, pick the clip to copy the motion from.',
    placeholder: 'Who is in the shot, what they do, where, and how the camera sees it',
    submit: 'Generate the clip',
    working: 'Making a new clip',
    use: 'Insert in the film',
  },
  upscale: {
    icon: 'i-upscale',
    title: 'Upscale',
    intro: 'Sharpens detail and makes the picture larger. The original stays as a take.',
    submit: 'Upscale this clip',
    working: 'Upscaling',
    use: 'Use as the clip’s take',
  },
};

export const AI_TOOLS = Object.keys(TOOLS);

export function createAiTools({ project, getSequence, getItem, describe, loadVideos, framesFor, edit, select, setStatus, newId }) {
  const base = `/api/projects/${encodeURIComponent(project)}`;
  const dialog = $('ai-dialog');
  const el = {
    icon: $('ai-icon'), title: $('ai-title'), intro: $('ai-intro'),
    frames: $('ai-frames'), frameA: $('ai-frame-a'), frameALabel: $('ai-frame-a-label'),
    frameBBox: $('ai-frame-b-box'), frameB: $('ai-frame-b'), frameBLabel: $('ai-frame-b-label'),
    refsBox: $('ai-refs-box'), refs: $('ai-refs'), motionBox: $('ai-motion-box'), motion: $('ai-motion'),
    startBox: $('ai-start-box'), start: $('ai-start'), draw: $('ai-draw'),
    promptBox: $('ai-prompt-box'), promptLabel: $('ai-prompt-label'), prompt: $('ai-prompt'),
    polish: $('ai-polish'), polishGo: $('ai-polish-go'), polishUndo: $('ai-polish-undo'), polishState: $('ai-polish-state'),
    generate: $('ai-generate'), model: $('ai-model'), seconds: $('ai-seconds'), resolution: $('ai-resolution'), ratio: $('ai-ratio'),
    audioBox: $('ai-audio-box'), audio: $('ai-audio'), countBox: $('ai-count-box'), count: $('ai-count'),
    upscale: $('ai-upscale'), factor: $('ai-factor'), mode: $('ai-mode'),
    keepBox: $('ai-keep-box'), keep: $('ai-keep'),
    faces: $('ai-faces'), faceRefs: $('ai-face-refs'), facesState: $('ai-faces-state'), facesMatch: $('ai-faces-match'), facesUndo: $('ai-faces-undo'),
    note: $('ai-note'), submit: $('ai-submit'), cancel: $('ai-cancel'), form: $('ai-form'),
    tray: $('ai-jobs'), list: $('ai-job-list'),
  };
  let ticket = 0; // the dialog session: late answers for an older one are dropped
  let current = null; // what Generate sends

  async function call(path, body) {
    const response = await fetch(base + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok) {
      const detail = data && (typeof data.detail === 'string' ? data.detail : data.error);
      throw new Error(detail || 'The server could not do that. Try again.');
    }
    return data;
  }

  function note(text, tone = '') {
    el.note.textContent = text;
    el.note.dataset.tone = tone;
  }

  function fill(select, values, labelFor = String) {
    select.replaceChildren();
    for (const value of values) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = labelFor(value);
      select.append(option);
    }
  }

  // The clip's active take, in the seconds the server speaks.
  function span(clip) {
    const { num, den } = getSequence().rate;
    const take = clip.takes[clip.active];
    return { video_id: take.media_id, start: (take.source_in * den) / num, end: (take.source_out * den) / num };
  }

  function clipAndNext(clipId) {
    const primary = getSequence().primary;
    const index = primary.findIndex((clip) => clip.id === clipId);
    return { index, clip: primary[index] ?? null, next: primary[index + 1] ?? null };
  }

  // ---- the dialog --------------------------------------------------------------------

  function reset(tool) {
    const spec = TOOLS[tool];
    el.icon.setAttribute('href', `#${spec.icon}`);
    el.title.textContent = spec.title;
    el.intro.textContent = spec.intro;
    el.submit.textContent = spec.submit;
    el.submit.disabled = true;
    el.frames.hidden = true;
    el.frameBBox.hidden = true;
    el.frameA.removeAttribute('src');
    el.frameB.removeAttribute('src');
    el.startBox.hidden = true;
    el.start.replaceChildren();
    el.refsBox.hidden = true;
    el.refs.replaceChildren();
    el.faces.hidden = true;
    el.faces.open = false;
    el.faceRefs.replaceChildren();
    el.facesState.textContent = '';
    el.facesMatch.onclick = null;
    el.facesMatch.disabled = false;
    el.facesUndo.onclick = null;
    el.facesUndo.hidden = true;
    el.motionBox.hidden = true;
    el.motion.replaceChildren();
    el.motion.onchange = null;
    el.start.onchange = null;
    el.draw.onclick = null;
    el.draw.disabled = false;
    el.promptBox.hidden = tool === 'upscale';
    el.promptLabel.textContent = tool === 'expand' ? 'What the new edges show' : tool === 'regenerate' || tool === 'new-clip' ? 'The shot' : 'What happens';
    el.prompt.value = '';
    el.prompt.readOnly = false;
    el.prompt.rows = 3;
    el.prompt.placeholder = spec.placeholder || '';
    el.polish.hidden = true;
    el.polishGo.onclick = null;
    el.polishGo.disabled = false;
    el.polishUndo.onclick = null;
    el.polishUndo.hidden = true;
    el.polishState.textContent = '';
    el.generate.hidden = tool === 'expand' || tool === 'upscale';
    el.audioBox.hidden = el.generate.hidden;
    el.countBox.hidden = el.generate.hidden;
    el.count.value = '1';
    el.upscale.hidden = tool !== 'upscale';
    el.keepBox.hidden = tool !== 'expand';
    el.keep.checked = true;
    el.audio.checked = false;
    el.factor.value = '2';
    el.mode.value = '0';
    for (const select of [el.model, el.seconds, el.resolution, el.ratio]) select.replaceChildren();
    for (const control of [el.model, el.seconds, el.resolution, el.ratio, el.audio, el.count]) control.onchange = null;
    el.prompt.oninput = null;
    note('Getting things ready…');
  }

  // `preset` fills the dialog once it is ready: {prompt, audio, storyShot}.
  async function open(tool, clipId, preset = null) {
    const spec = TOOLS[tool];
    const { clip, next } = clipAndNext(clipId);
    if (!spec || (!clip && tool !== 'new-clip')) return;
    if (tool === 'connect' && !next) {
      setStatus('This is the last clip, so there is nothing to connect it to.', 'warning');
      return;
    }
    const mine = ++ticket;
    current = null;
    reset(tool);
    if (!dialog.open) dialog.showModal();
    const alive = () => mine === ticket && dialog.open;
    try {
      if (tool === 'expand' || tool === 'upscale') await prepareEnhance(tool, clip, alive);
      else await prepareGenerate(tool, clip, next, alive);
      if (preset && alive()) {
        if (preset.audio && !el.audio.disabled) el.audio.checked = true;
        if (preset.prompt) el.prompt.value = preset.prompt;
        if (current) current.storyShot = preset.storyShot || null;
        el.prompt.oninput?.();
      }
    } catch (error) {
      if (alive()) note(error.message, 'error');
    }
  }

  async function prepareEnhance(tool, clip, alive) {
    const source = span(clip);
    const length = source.end - source.start;
    const options = await call('/enhancement-options');
    if (!alive()) return;
    const requestId = crypto.randomUUID();
    const ratio = getSequence().canvas.aspect_ratio;
    if (tool === 'expand') {
      el.prompt.value = 'Extend the surrounding scene with matching lighting, perspective and motion.';
      el.intro.textContent = `Paints new picture around this ${length.toFixed(1)}s clip so it fills ${ratio}.`;
    }
    const connected = tool === 'upscale' ? options.upscale_configured : options.configured;
    const limit = tool === 'upscale' ? options.upscale_max_seconds : options.expand_max_seconds;
    if (!connected) {
      note(tool === 'upscale' ? 'Connect OpenRouter in the studio’s Settings to upscale.' : 'Connect your fal key in the studio’s Settings to expand.', 'warning');
      return;
    }
    if (!options.storage_ready) {
      note('Connect media storage in the studio’s Settings first.', 'warning');
      return;
    }
    if (length > limit) {
      note(`Trim this clip to ${limit} seconds or less first.`, 'warning');
      return;
    }
    note(`Paid, through ${tool === 'upscale' ? 'OpenRouter' : 'fal'}. The price depends on size and length.`);
    current = {
      tool,
      clipId: clip.id,
      send: () => call('/enhancements', {
        request_id: requestId, ...source, operation: tool, aspect_ratio: ratio,
        factor: Number(el.factor.value), creativity: Number(el.mode.value),
        prompt: el.prompt.value.trim() || undefined, preserve_center: el.keep.checked,
      }),
    };
    el.submit.disabled = false;
  }

  // Pictures a lead-in can start on: the end of the clip before it on the
  // timeline, then the film's storyboard images. Providers refuse an ending
  // frame without a starting one, so Extend before always sends both.
  async function startChoices(clip, offline) {
    const primary = getSequence().primary;
    const before = primary[primary.findIndex((entry) => entry.id === clip.id) - 1] ?? null;
    const [previous, info] = await Promise.all([
      before ? call('/extension-boundary', { ...span(before), direction: 'after' }).catch(() => null) : null,
      call(''),
    ]);
    const shots = new Map();
    (info.project?.scenes || []).forEach((scene, sceneIndex) => (scene.shots || []).forEach((shot, shotIndex) => {
      shots.set(shot.id, { code: `S${sceneIndex + 1}.${shotIndex + 1}`, order: sceneIndex * 1000 + shotIndex, count: 0 });
    }));
    const pictures = (info.versions || [])
      .filter((v) => v.status === 'ok' && v.image_url && shots.has(v.shot_id) && !v.settings?.extension && !v.settings?.boundary_time_s)
      .filter((v) => offline || !['offline', 'MockImageProvider'].includes(v.model))
      .sort((a, b) => shots.get(a.shot_id).order - shots.get(b.shot_id).order || String(a.created_at).localeCompare(String(b.created_at)))
      .map((v) => {
        const shot = shots.get(v.shot_id);
        shot.count += 1;
        return { frame_id: v.version_id, shot_id: v.shot_id, image_url: v.image_url, label: `Storyboard ${shot.code} · picture ${shot.count}` };
      });
    return previous ? [{ ...previous, label: 'End of the clip before' }, ...pictures] : pictures;
  }

  // A new clip made from character references alone. Providers ignore
  // references once a frame is pinned, so this never sends one. The server
  // still files the video under a storyboard shot: the selected clip's, or
  // the film's first. Returns null when the film has nothing to make it from.
  async function characterSetup(item) {
    const info = await call('');
    const refs = info.image_references || [];
    const firstShot = (info.project?.scenes || []).flatMap((scene) => scene.shots || [])[0];
    const shotId = item?.shot_id || firstShot?.id || '';
    if (!refs.length) {
      note('This film has no character references yet. Add some in the studio (a character sheet or an uploaded reference image), then come back.', 'warning');
      return null;
    }
    if (!shotId) {
      note('This film has no storyboard shots yet, so there is nowhere to file a new clip.', 'warning');
      return null;
    }
    // Start with the characters the selected clip already uses.
    const known = new Set(refs.map((ref) => ref.id));
    const picked = (item?.reference_mode === 'character' ? item.reference_ids : info.shot_reference_ids?.[item?.shot_id]) || [];
    return { refs, shotId, picked: picked.filter((id) => known.has(id)) };
  }

  function showRefs(setup, onChange, into = el.refs) {
    if (into === el.refs) el.refsBox.hidden = false;
    for (const ref of setup.refs) {
      const label = document.createElement('label');
      label.className = 'ai-ref';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = ref.id;
      box.checked = setup.picked.includes(ref.id);
      box.addEventListener('change', onChange);
      const img = document.createElement('img');
      img.alt = '';
      img.loading = 'lazy';
      img.src = `${base}/references/${encodeURIComponent(ref.id)}`;
      const name = document.createElement('span');
      name.textContent = ref.name || 'Reference';
      label.append(box, img, name);
      into.append(label);
    }
  }

  const pickedRefs = (from = el.refs) => [...from.querySelectorAll('input:checked')].map((box) => box.value);

  async function prepareGenerate(tool, clip, next, alive) {
    const source = clip ? span(clip) : null;
    const item = source ? getItem(source.video_id) : null;
    let boundary = null;
    let far = null;
    let nextSource = null;
    let starts = [];
    let cast = null;
    if (tool === 'new-clip') {
      cast = await characterSetup(item);
      if (!cast || !alive()) {
        el.promptBox.hidden = true;
        el.generate.hidden = true;
        el.audioBox.hidden = true;
        return;
      }
    } else if (tool === 'regenerate') {
      if (!item || !item.shot_id) {
        note('This video was not made from a storyboard shot, so there is nothing to regenerate it from.', 'warning');
        return;
      }
    } else if (tool === 'connect') {
      nextSource = span(next);
      [boundary, far] = await Promise.all([
        call('/extension-boundary', { ...source, direction: 'after' }),
        call('/extension-boundary', { ...nextSource, direction: 'before' }),
      ]);
    } else {
      boundary = await call('/extension-boundary', { ...source, direction: tool === 'extend-before' ? 'before' : 'after' });
    }
    const available = await call('/video-models');
    if (tool === 'extend-before') starts = await startChoices(clip, available.offline);
    if (!alive()) return;
    const start = () => starts.find((entry) => entry.frame_id === el.start.value) ?? null;

    if (boundary) {
      el.frames.hidden = false;
      el.frameA.src = boundary.image_url;
      el.frameALabel.textContent = 'Starts on this frame';
      if (tool === 'extend-before') {
        el.frameBBox.hidden = false;
        el.frameB.src = boundary.image_url;
        el.frameBLabel.textContent = 'Ends on this frame';
        el.frameA.removeAttribute('src');
        el.frameALabel.textContent = 'Choose a starting picture';
      }
      if (far) {
        el.frameBBox.hidden = false;
        el.frameB.src = far.image_url;
        el.frameBLabel.textContent = 'Ends on this frame';
      }
    }
    const positions = (model) => model.frame_positions || [];
    const choices = (available.models || []).filter((model) => {
      if (tool === 'new-clip') return model.character_references;
      if (tool === 'connect' || tool === 'extend-before') return positions(model).includes('first_frame') && positions(model).includes('last_frame');
      if (tool === 'regenerate') {
        const mode = item.reference_mode || 'shot';
        if (mode === 'character') return model.character_references;
        return mode === 'text' || positions(model).includes('first_frame') || model.picture_as_reference;
      }
      return positions(model).includes(boundary.anchor_position);
    });
    if (!choices.length) {
      el.promptBox.hidden = true;
      el.generate.hidden = true;
      el.audioBox.hidden = true;
      note(tool === 'new-clip'
        ? (available.offline ? 'Character clips need a real video model. Connect OpenRouter in the studio’s Settings.' : 'No connected video model takes character references. Choose another provider in the studio’s Settings.')
        : tool === 'regenerate'
        ? 'No connected video model can make this shot. Choose another provider in the studio’s Settings.'
        : `No connected video model can ${tool === 'extend-after' ? 'start from a picture' : 'go from one picture to another'}. Choose another provider in the studio’s Settings.`, 'warning');
      return;
    }
    fill(el.model, choices.map((model) => model.id), (id) => choices.find((model) => model.id === id).name || id);
    // Copy motion: any clip on the timeline can lend its movement to a new character clip.
    const motionClips = tool === 'new-clip' ? getSequence().primary.filter((entry) => entry.takes?.[entry.active]?.media_id) : [];
    const motionClip = () => motionClips.find((entry) => entry.id === el.motion.value) ?? null;
    const motionSpan = () => {
      const picked = motionClip();
      if (!picked) return null;
      const range = span(picked);
      return { ...range, end: Math.min(range.end, range.start + MOTION_MAX_SECONDS) };
    };
    if (tool === 'regenerate') {
      el.prompt.value = item.prompt || '';
      if (choices.some((model) => model.id === item.model)) el.model.value = item.model;
    }
    // Extend starts from the planned shot either side of this one, when the
    // plan has one; the person edits it, and nothing is paid until Generate.
    if ((tool === 'extend-after' || tool === 'extend-before') && boundary?.suggested_prompt) {
      el.prompt.value = boundary.suggested_prompt;
      el.intro.textContent = `${TOOLS[tool].intro} The box is filled in from the ${tool === 'extend-after' ? 'next' : 'previous'} planned shot. Edit it before you generate.`;
    }

    // One id for the life of the dialog's settings: a retry after a dropped
    // connection finds the job the server already started instead of paying twice.
    let requestId = crypto.randomUUID();
    let version = 0;
    const body = () => {
      const common = {
        request_id: requestId, prompt: el.prompt.value.trim(), model: el.model.value,
        duration_s: Number(el.seconds.value), aspect_ratio: el.ratio.value, resolution: el.resolution.value, audio: el.audio.checked,
      };
      if (tool === 'regenerate') {
        return {
          ...common, shot_id: item.shot_id, frame_id: item.frame_id || '', anchor_position: item.anchor_position || 'first_frame',
          reference_mode: item.reference_mode || 'shot', reference_ids: item.reference_ids || [],
          regenerate_of: { ...source, clip_id: clip.id },
        };
      }
      if (tool === 'new-clip') {
        const motion = motionSpan();
        return { ...common, shot_id: cast.shotId, frame_id: '', reference_mode: 'character', reference_ids: pickedRefs(), ...(motion ? { motion_of: motion } : {}) };
      }
      if (tool === 'extend-before') {
        const from = start();
        return { ...common, shot_id: from?.shot_id || boundary.shot_id, frame_id: from?.frame_id || '', end_frame_id: boundary.frame_id, reference_mode: 'shot' };
      }
      if (tool === 'connect') {
        return {
          ...common, shot_id: boundary.shot_id, frame_id: boundary.frame_id, end_frame_id: far.frame_id, reference_mode: 'shot',
          connect_of: {
            before_clip_id: clip.id, before_video_id: source.video_id, before_start: source.start, before_end: source.end,
            after_clip_id: next.id, after_video_id: nextSource.video_id, after_start: nextSource.start, after_end: nextSource.end,
          },
        };
      }
      return { ...common, shot_id: boundary.shot_id, frame_id: boundary.frame_id, anchor_position: boundary.anchor_position, reference_mode: 'shot', reference_ids: [] };
    };

    async function estimate() {
      const token = ++version;
      el.submit.disabled = true;
      if (tool === 'extend-before' && !start()) {
        note(starts.length ? 'Choose the picture the lead-in starts on, or draw one with AI.' : 'Describe what happens, then draw a starting picture with AI.');
        return;
      }
      if (tool === 'new-clip' && !pickedRefs().length) {
        note('Tick one or more characters to put in the shot.');
        return;
      }
      if (!el.prompt.value.trim()) {
        note('Describe it to see what it costs.');
        return;
      }
      note('Working out the cost…');
      try {
        const result = await call('/video-estimate', body());
        if (token !== version || !alive()) return;
        const count = Number(el.count.value) || 1;
        const each = count > 1 ? ` each · ${count} versions, about $${(Number(result.cost) * count).toFixed(2)} in all` : ' to make';
        note(result.offline ? 'Offline preview · no charge' : result.cost == null ? 'Paid generation · no estimate available' : `About $${Number(result.cost).toFixed(2)}${each}`);
        el.submit.disabled = false;
      } catch (error) {
        if (token === version && alive()) note(error.message, 'error');
      }
    }
    function changed() {
      requestId = crypto.randomUUID();
      estimate();
    }
    function sync() {
      const model = choices.find((entry) => entry.id === el.model.value);
      if (!model) return;
      const durations = model.durations?.length ? model.durations : Array.from({ length: model.duration_max || 5 }, (_, i) => i + 1);
      fill(el.seconds, durations, (n) => `${n}s`);
      const motion = motionSpan();
      const wanted = tool === 'regenerate' ? Math.round(item.duration_s || 5) : motion ? Math.round(motion.end - motion.start) : 5;
      if (durations.includes(wanted)) el.seconds.value = String(wanted);
      else if (motion) el.seconds.value = String(durations.find((n) => n >= wanted) ?? durations[durations.length - 1]);
      fill(el.resolution, model.resolutions || []);
      fill(el.ratio, model.ratios || []);
      const canvasRatio = getSequence().canvas.aspect_ratio;
      if ((model.ratios || []).includes(canvasRatio)) el.ratio.value = canvasRatio;
      el.audio.disabled = !model.audio || !!model.audio_always;
      el.audio.checked = !!model.audio_always;
      el.audioBox.title = model.audio ? '' : 'This model makes silent video';
      changed();
    }
    if (tool === 'extend-before') {
      el.startBox.hidden = false;
      const list = () => fill(el.start, ['', ...starts.map((entry) => entry.frame_id)], (id) => (id ? starts.find((entry) => entry.frame_id === id).label : 'Choose a picture…'));
      list();
      if (starts[0]?.label === 'End of the clip before') el.start.value = starts[0].frame_id;
      const show = () => {
        const from = start();
        if (from) el.frameA.src = from.image_url;
        else el.frameA.removeAttribute('src');
        el.frameALabel.textContent = from ? 'Starts on this picture' : 'Choose a starting picture';
      };
      show();
      el.start.onchange = () => {
        show();
        changed();
      };
      let drawn = 0;
      el.draw.onclick = async () => {
        const prompt = el.prompt.value.trim();
        if (!prompt) {
          note('Describe what happens first. The picture is drawn from that.', 'warning');
          el.prompt.focus();
          return;
        }
        el.draw.disabled = true;
        el.submit.disabled = true;
        version += 1; // an estimate still in flight is for the old start
        note(available.offline ? 'Drawing an offline placeholder…' : 'Drawing a starting picture with this shot’s image model. This is a paid image.');
        try {
          const made = await call('/lead-in-start', { boundary_id: boundary.frame_id, prompt });
          if (!alive()) return;
          drawn += 1;
          starts = [{ ...made, label: `Drawn with AI · ${drawn}` }, ...starts];
          list();
          el.start.value = made.frame_id;
          show();
          changed();
        } catch (error) {
          if (alive()) note(error.message, 'error');
        } finally {
          el.draw.disabled = false;
        }
      };
    }
    // Keep faces on model: redraw the boundary frame so its people match the
    // character references, then extend from the redrawn frame instead.
    // Providers ignore references once a frame is pinned, so this is the only
    // way the characters reach an extension.
    async function keepFaces() {
      const setup = await characterSetup(item).catch(() => null);
      if (!setup || !alive()) return;
      const original = boundary;
      const frame = tool === 'extend-before' ? { img: el.frameB, label: el.frameBLabel, text: 'Ends on this frame' } : { img: el.frameA, label: el.frameALabel, text: 'Starts on this frame' };
      const use = (picked, matched) => {
        boundary = picked;
        frame.img.src = picked.image_url;
        frame.label.textContent = matched ? `${frame.text} · faces matched` : frame.text;
        el.facesState.textContent = matched ? '· faces matched' : '';
        el.facesUndo.hidden = !matched;
        changed();
      };
      el.faces.hidden = false;
      showRefs(setup, () => {}, el.faceRefs);
      el.facesUndo.onclick = () => use(original, false);
      el.facesMatch.onclick = async () => {
        const ids = pickedRefs(el.faceRefs);
        if (!ids.length) {
          note('Tick the characters whose faces should match.', 'warning');
          return;
        }
        el.facesMatch.disabled = true;
        el.submit.disabled = true;
        version += 1; // an estimate still in flight is for the old frame
        note(available.offline ? 'Redrawing an offline placeholder…' : 'Redrawing the frame with this shot’s image model. This is a paid picture.');
        try {
          const made = await call('/match-faces', { boundary_id: original.frame_id, reference_ids: ids });
          if (!alive()) return;
          use({ ...original, ...made }, true);
        } catch (error) {
          if (alive()) note(error.message, 'error');
        } finally {
          el.facesMatch.disabled = false;
        }
      };
    }
    if (tool === 'new-clip') {
      showRefs(cast, changed);
      if (motionClips.length) {
        el.motionBox.hidden = false;
        fill(el.motion, ['', ...motionClips.map((entry) => entry.id)], (id) => (id ? describe(motionClips.find((entry) => entry.id === id)).name : 'Nothing: the description sets the motion'));
        el.motion.onchange = () => {
          // Only models that take a reference video can copy motion.
          const usable = choices.filter((model) => !motionClip() || model.camera_reference);
          if (!usable.length) {
            el.motion.value = '';
            note('None of the connected character models can take a reference video. Choose another provider in the studio’s Settings.', 'warning');
            return;
          }
          const was = el.model.value;
          fill(el.model, usable.map((model) => model.id), (id) => usable.find((model) => model.id === id).name || id);
          if (usable.some((model) => model.id === was)) el.model.value = was;
          el.promptLabel.textContent = motionClip() ? 'Where it happens and who does it' : 'The shot';
          el.prompt.placeholder = motionClip() ? 'The setting and your characters. The movement and camera come from the clip.' : TOOLS['new-clip'].placeholder;
          sync();
        };
      }
    }
    if (tool === 'extend-after' || tool === 'extend-before') await keepFaces();
    // Make it cinematic: the story model rewrites the rough description as a
    // proper shot (camera, lens, light, mood) in the film's style. Text only:
    // the person reads it, edits it or undoes it before anything is paid for.
    let typed = null;
    el.polish.hidden = false;
    el.polishGo.onclick = async () => {
      const text = el.prompt.value.trim();
      if (!text) {
        note('Write a rough idea first, then make it cinematic.', 'warning');
        el.prompt.focus();
        return;
      }
      el.polishGo.disabled = true;
      el.prompt.readOnly = true;
      el.polishState.textContent = 'Rewriting as a cinematic shot…';
      try {
        const made = await call('/cinematic-prompt', {
          prompt: text, tool, reference_ids: tool === 'new-clip' ? pickedRefs() : [], motion_copied: !!motionClip(),
          duration_s: Number(el.seconds.value) || undefined, aspect_ratio: el.ratio.value || undefined,
        });
        if (!alive()) return;
        if (typed === null) typed = el.prompt.value;
        el.prompt.value = made.prompt;
        el.prompt.rows = 6;
        el.polishUndo.hidden = false;
        el.polishState.textContent = 'Rewritten. Edit it, press again for another take, or undo.';
        el.prompt.oninput?.();
      } catch (error) {
        if (alive()) el.polishState.textContent = error.message;
      } finally {
        el.polishGo.disabled = false;
        el.prompt.readOnly = false;
      }
    };
    el.polishUndo.onclick = () => {
      if (typed === null) return;
      el.prompt.value = typed;
      typed = null;
      el.polishUndo.hidden = true;
      el.polishState.textContent = '';
      el.prompt.oninput?.();
    };
    let timer = null;
    el.model.onchange = sync;
    for (const control of [el.seconds, el.resolution, el.ratio, el.audio]) control.onchange = changed;
    el.count.onchange = () => estimate(); // the same request ids: only the price shown changes
    el.prompt.oninput = () => {
      version += 1;
      el.submit.disabled = true;
      clearTimeout(timer);
      timer = setTimeout(changed, 350);
    };
    // Version 1 keeps the dialog's request id (a retry finds it); each extra version is a request of its own.
    current = {
      tool, clipId: clip?.id ?? null, otherClipId: next && tool === 'connect' ? next.id : null,
      count: () => Number(el.count.value) || 1,
      send: (n = 0) => call('/videos', n ? { ...body(), request_id: crypto.randomUUID() } : body()),
    };
    sync();
    el.prompt.focus();
  }

  el.form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!current || el.submit.disabled) return;
    const job = current;
    el.submit.disabled = true;
    note('Starting…');
    try {
      const count = job.count ? job.count() : 1;
      const sequence = getSequence();
      const clip = sequence.primary.find((entry) => entry.id === job.clipId);
      const name = job.tool === 'new-clip' ? (clip ? `after ${describe(clip).name}` : 'at the end') : clip ? describe(clip).name : 'Clip';
      let group = null;
      for (let n = 0; n < count; n += 1) {
        if (n) note(`Starting version ${n + 1} of ${count}…`);
        let item = null;
        try {
          item = await job.send(n);
        } catch (error) {
          if (!n) throw error;
          setStatus(`Started ${n} of ${count} versions. The next one was refused: ${error.message}`, 'warning');
          break;
        }
        group ??= item.id;
        addJob({
          id: item.id, tool: job.tool, clipId: job.clipId, otherClipId: job.otherClipId || null, status: 'working', error: '',
          name: count > 1 ? `version ${n + 1} of ${count} · ${name}` : name, ...(count > 1 ? { group } : {}),
          ...(job.storyShot ? { storyShot: job.storyShot } : {}),
        });
      }
      dialog.close();
      setStatus(`${TOOLS[job.tool].working}… Your film stays as it is until you use the result.`);
    } catch (error) {
      note(error.message, 'error');
      el.submit.disabled = false;
    }
  });
  el.cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    ticket += 1;
    current = null;
  });
  // Editor shortcuts (Space, Delete, J K L…) stay out of the dialog.
  dialog.addEventListener('keydown', (event) => event.stopPropagation());

  // ---- the tray: jobs in flight and results waiting to be used ---------------------------

  const storeKey = `moviecrew-ai-jobs:${project}`;
  let jobs = [];
  let pollTimer = null;

  function remember() {
    try {
      localStorage.setItem(storeKey, JSON.stringify(jobs));
    } catch {
      // Private windows may refuse storage; the tray still works until reload.
    }
  }

  function addJob(job) {
    jobs = [job, ...jobs.filter((entry) => entry.id !== job.id)];
    remember();
    renderTray();
    poll();
  }

  function dropJob(id) {
    jobs = jobs.filter((entry) => entry.id !== id);
    remember();
    renderTray();
  }

  function renderTray() {
    el.tray.hidden = !jobs.length;
    el.list.replaceChildren();
    for (const job of jobs) {
      const spec = TOOLS[job.tool];
      const li = document.createElement('li');
      li.className = 'ai-job';
      li.dataset.state = job.status;
      const text = document.createElement('div');
      text.className = 'ai-job-text';
      const name = document.createElement('strong');
      name.textContent = `${spec.title} · ${job.name}`;
      const state = document.createElement('small');
      state.textContent = job.status === 'working' ? `${spec.working}…` : job.status === 'ready' ? 'Ready to use' : job.error || 'This did not finish.';
      text.append(name, state);
      li.append(text);
      const actions = document.createElement('div');
      actions.className = 'ai-job-actions';
      if (job.status === 'ready') {
        const use = document.createElement('button');
        use.type = 'button';
        use.className = 'ai-job-use';
        use.textContent = job.placedClipId ? 'Add as another take' : spec.use;
        use.title = job.placedClipId ? 'Keeps the version you used; switch takes with Y' : '';
        use.addEventListener('click', () => useResult(job));
        actions.append(use);
        const url = getItem(job.id)?.video_url;
        if (url) {
          const preview = document.createElement('button');
          preview.type = 'button';
          preview.className = 'ai-job-dismiss';
          preview.textContent = 'Preview';
          preview.setAttribute('aria-expanded', 'false');
          preview.addEventListener('click', () => {
            const open = li.querySelector('video');
            if (open) {
              open.remove();
              preview.setAttribute('aria-expanded', 'false');
              return;
            }
            const video = document.createElement('video');
            video.className = 'ai-job-preview';
            video.src = url;
            video.controls = true;
            video.autoplay = true;
            video.playsInline = true;
            li.insertBefore(video, actions);
            preview.setAttribute('aria-expanded', 'true');
          });
          actions.append(preview);
        }
      }
      if (job.status !== 'working') {
        const dismiss = document.createElement('button');
        dismiss.type = 'button';
        dismiss.className = 'ai-job-dismiss';
        dismiss.textContent = job.status === 'ready' ? 'Not now' : 'Dismiss';
        dismiss.title = job.status === 'ready' ? 'Leave it in Media for later' : '';
        dismiss.addEventListener('click', () => dropJob(job.id));
        actions.append(dismiss);
      }
      if (actions.childElementCount) li.append(actions);
      el.list.append(li);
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
        found = null; // a dropped request: ask again
      }
      if (found) {
        let finished = false;
        for (const job of jobs) {
          if (job.status !== 'working') continue;
          const item = found.find((entry) => entry.id === job.id);
          if (!item) {
            job.status = 'failed';
            job.error = 'This job is no longer on the server.';
          } else if (item.status === 'complete') {
            job.status = 'ready';
            finished = true;
          } else if (STOPPED.includes(item.status)) {
            job.status = 'failed';
            job.error = item.error || 'The generation did not finish.';
          }
        }
        if (finished) {
          await loadVideos();
          setStatus('Your AI clip is ready. Find it under “Made with AI” in Media.');
        }
        remember();
        renderTray();
      }
      poll();
    }, POLL_MS);
  }

  // An extension starts (or, before a clip, ends) on the very frame it was made
  // from, which the film already shows: leave that frame out so the join
  // doesn't stutter. A bridge repeats both ends.
  function seamTake(tool, mediaId, frames) {
    const head = (tool === 'extend-after' || tool === 'connect') && frames > 2 ? 1 : 0;
    const tail = (tool === 'extend-before' || tool === 'connect') && frames - head > 2 ? 1 : 0;
    return { media_id: mediaId, source_in: head, source_out: frames - tail };
  }

  // Once one version is in the film, the others become takes of that clip.
  function placeSiblings(job, clipId) {
    if (!job.group) return;
    for (const other of jobs) if (other.group === job.group && other.id !== job.id) other.placedClipId = clipId;
    remember();
  }

  async function useResult(job) {
    const frames = framesFor(job.id);
    if (!frames) return;
    const sequence = getSequence();
    const index = sequence.primary.findIndex((clip) => clip.id === job.clipId);
    if (job.tool === 'new-clip') {
      // After the clip it was made from; at the end when that clip is gone.
      const fresh = { id: newId(), takes: [{ media_id: job.id, source_in: 0, source_out: frames }], active: 0, mute: false, gain_db: 0 };
      const outcome = await edit([{ op: 'insert_clip', index: index < 0 ? sequence.primary.length : index + 1, clip: fresh }], 'Insert new clip');
      if (outcome.ok) {
        select(fresh.id);
        placeSiblings(job, fresh.id);
        dropJob(job.id);
      }
      return;
    }
    // Another version of one already in the film: it joins that clip as a take.
    const placed = job.placedClipId ? sequence.primary.find((clip) => clip.id === job.placedClipId) : null;
    if (placed) {
      const outcome = await edit([{ op: 'add_take', clip_id: placed.id, take: seamTake(job.tool, job.id, frames) }], 'Add another version');
      if (outcome.ok) {
        select(placed.id);
        setStatus(`Added as take ${placed.takes.length + 1}. Press Y to switch between versions.`);
        dropJob(job.id);
      }
      return;
    }
    if (index < 0) {
      setStatus('That clip is no longer in the film. The new video is in Media: use Append or Insert.', 'warning');
      dropJob(job.id);
      return;
    }
    let outcome = null;
    if (job.tool === 'regenerate' || job.tool === 'expand' || job.tool === 'upscale') {
      const clip = sequence.primary[index];
      outcome = await edit([
        { op: 'add_take', clip_id: clip.id, take: { media_id: job.id, source_in: 0, source_out: frames } },
        { op: 'select_take', clip_id: clip.id, index: clip.takes.length },
      ], 'Use AI take');
      if (outcome.ok) select(clip.id);
    } else {
      const fresh = { id: newId(), takes: [seamTake(job.tool, job.id, frames)], active: 0, mute: false, gain_db: 0, ...(job.storyShot ? { story_shot: job.storyShot } : {}) };
      const at = job.tool === 'extend-before' ? index : index + 1;
      outcome = await edit([{ op: 'insert_clip', index: at, clip: fresh }], job.tool === 'connect' ? 'Insert bridge' : 'Insert extension');
      if (outcome.ok) {
        select(fresh.id);
        placeSiblings(job, fresh.id);
      }
    }
    if (outcome.ok) dropJob(job.id);
  }

  // Pick up jobs started before a reload.
  function restore() {
    try {
      const saved = JSON.parse(localStorage.getItem(storeKey) || '[]');
      if (Array.isArray(saved)) jobs = saved.filter((job) => job && TOOLS[job.tool] && typeof job.id === 'string');
    } catch {
      jobs = [];
    }
    // A job that finished while the page was closed: check it once more.
    for (const job of jobs) if (job.status === 'ready' && !getItem(job.id)) job.status = 'working';
    renderTray();
    poll();
  }

  return { open, restore };
}
