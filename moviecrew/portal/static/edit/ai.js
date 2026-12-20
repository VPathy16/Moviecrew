// "Make more with AI" for a clip on the timeline: extend it before or after,
// connect it to the next clip, regenerate it as a new take, expand its canvas
// or upscale it. Each tool asks the server for a new video; nothing in the
// film changes until the result is ready and you choose to use it.
//
// The dialog and the tray markup live in index.html.

const POLL_MS = 3000;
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
    startBox: $('ai-start-box'), start: $('ai-start'), draw: $('ai-draw'),
    promptBox: $('ai-prompt-box'), promptLabel: $('ai-prompt-label'), prompt: $('ai-prompt'),
    generate: $('ai-generate'), model: $('ai-model'), seconds: $('ai-seconds'), resolution: $('ai-resolution'), ratio: $('ai-ratio'),
    audioBox: $('ai-audio-box'), audio: $('ai-audio'),
    upscale: $('ai-upscale'), factor: $('ai-factor'), mode: $('ai-mode'),
    keepBox: $('ai-keep-box'), keep: $('ai-keep'),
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
    el.start.onchange = null;
    el.draw.onclick = null;
    el.draw.disabled = false;
    el.promptBox.hidden = tool === 'upscale';
    el.promptLabel.textContent = tool === 'expand' ? 'What the new edges show' : tool === 'regenerate' ? 'The shot' : 'What happens';
    el.prompt.value = '';
    el.prompt.placeholder = spec.placeholder || '';
    el.generate.hidden = tool === 'expand' || tool === 'upscale';
    el.audioBox.hidden = el.generate.hidden;
    el.upscale.hidden = tool !== 'upscale';
    el.keepBox.hidden = tool !== 'expand';
    el.keep.checked = true;
    el.audio.checked = false;
    el.factor.value = '2';
    el.mode.value = '0';
    for (const select of [el.model, el.seconds, el.resolution, el.ratio]) select.replaceChildren();
    for (const control of [el.model, el.seconds, el.resolution, el.ratio, el.audio]) control.onchange = null;
    el.prompt.oninput = null;
    note('Getting things ready…');
  }

  async function open(tool, clipId) {
    const spec = TOOLS[tool];
    const { clip, next } = clipAndNext(clipId);
    if (!spec || !clip) return;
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

  async function prepareGenerate(tool, clip, next, alive) {
    const source = span(clip);
    const item = getItem(source.video_id);
    let boundary = null;
    let far = null;
    let nextSource = null;
    let starts = [];
    if (tool === 'regenerate') {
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
      note(tool === 'regenerate'
        ? 'No connected video model can make this shot. Choose another provider in the studio’s Settings.'
        : `No connected video model can ${tool === 'extend-after' ? 'start from a picture' : 'go from one picture to another'}. Choose another provider in the studio’s Settings.`, 'warning');
      return;
    }
    fill(el.model, choices.map((model) => model.id), (id) => choices.find((model) => model.id === id).name || id);
    if (tool === 'regenerate') {
      el.prompt.value = item.prompt || '';
      if (choices.some((model) => model.id === item.model)) el.model.value = item.model;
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
      if (!el.prompt.value.trim()) {
        note('Describe it to see what it costs.');
        return;
      }
      note('Working out the cost…');
      try {
        const result = await call('/video-estimate', body());
        if (token !== version || !alive()) return;
        note(result.offline ? 'Offline preview · no charge' : result.cost == null ? 'Paid generation · no estimate available' : `About $${Number(result.cost).toFixed(2)} to make`);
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
      const wanted = tool === 'regenerate' ? Math.round(item.duration_s || 5) : 5;
      if (durations.includes(wanted)) el.seconds.value = String(wanted);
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
    let timer = null;
    el.model.onchange = sync;
    for (const control of [el.seconds, el.resolution, el.ratio, el.audio]) control.onchange = changed;
    el.prompt.oninput = () => {
      version += 1;
      el.submit.disabled = true;
      clearTimeout(timer);
      timer = setTimeout(changed, 350);
    };
    current = { tool, clipId: clip.id, otherClipId: next && tool === 'connect' ? next.id : null, send: () => call('/videos', body()) };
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
      const item = await job.send();
      const sequence = getSequence();
      const clip = sequence.primary.find((entry) => entry.id === job.clipId);
      addJob({ id: item.id, tool: job.tool, clipId: job.clipId, otherClipId: job.otherClipId || null, name: clip ? describe(clip).name : 'Clip', status: 'working', error: '' });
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
        use.textContent = spec.use;
        use.addEventListener('click', () => useResult(job));
        actions.append(use);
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

  async function useResult(job) {
    const frames = framesFor(job.id);
    if (!frames) return;
    const sequence = getSequence();
    const index = sequence.primary.findIndex((clip) => clip.id === job.clipId);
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
      const fresh = { id: newId(), takes: [{ media_id: job.id, source_in: 0, source_out: frames }], active: 0, mute: false, gain_db: 0 };
      const at = job.tool === 'extend-before' ? index : index + 1;
      outcome = await edit([{ op: 'insert_clip', index: at, clip: fresh }], job.tool === 'connect' ? 'Insert bridge' : 'Insert extension');
      if (outcome.ok) select(fresh.id);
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
