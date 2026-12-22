// The story row: under the picture, which storyboard shot each clip plays,
// with the shot's spoken line, and how much of the planned story the film
// covers so far. A clip made straight from a shot plays it; an extension or a
// bridge plays nothing until you pick its shot (it is filed under the clip it
// started from, which is not the moment it shows). Picking is one command,
// set_clip_story_shot; the export's subtitles come from the same choice.
//
// From here you can also make what is missing: a planned shot not in the film
// opens Extend after on the clip before it in the story (or the last clip),
// with the shot's description and line as the prompt; a clip's line can be
// regenerated as spoken, with sound on.

import { layout } from './model.js';

const SUBTITLES_KEY = 'moviecrew-subtitles:';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** The planned shots in screening order: [{id, code, description, line, prompt}]. */
export function plannedShots(project) {
  const shots = new Map();
  (project?.scenes || []).forEach((scene, sceneIndex) => (scene.shots || []).forEach((shot, shotIndex) => {
    shots.set(shot.id, {
      id: shot.id,
      code: `S${sceneIndex + 1}.${shotIndex + 1}`,
      description: (shot.description || shot.action || '').trim(),
      line: (shot.spoken_line || '').trim(),
      speaker: shot.speaker_id || '',
    });
  }));
  const plan = project?.render_plan;
  const prompts = new Map((plan?.intents || []).map((intent) => [intent.shot_id, intent.description]));
  const order = (plan?.order || []).filter((id) => shots.has(id));
  const ids = order.length ? order : [...shots.keys()];
  return ids.map((id) => ({ ...shots.get(id), prompt: (prompts.get(id) || shots.get(id).description || '').trim() }));
}

/** The shot a video plays when no one has said: the same rule as the server's story_shot_of_media. */
export function defaultStoryShot(item) {
  if (!item || item.extension || item.connect_of || item.end_frame_id) return '';
  return item.shot_id || '';
}

export function createStory({ project, row, bar, pop, getSequence, getProject, getItem, getScale, edit, openAi, select }) {
  const subtitlesKey = SUBTITLES_KEY + project;
  const nodes = new Map();
  let opener = null;

  const shots = () => plannedShots(getProject());
  const shotOf = (clip) => clip.story_shot || defaultStoryShot(getItem(clip.takes[clip.active].media_id));

  // ---- the bar: coverage and subtitles ----
  const coverage = el('button', 'story-coverage');
  coverage.type = 'button';
  const subtitles = el('label', 'story-subtitles');
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.checked = localStorage.getItem(subtitlesKey) === '1';
  box.addEventListener('change', () => localStorage.setItem(subtitlesKey, box.checked ? '1' : '0'));
  subtitles.append(box, document.createTextNode('Subtitles in export'));
  subtitles.title = 'Burns each clip’s spoken line into the exported film and saves a subtitle file beside it';
  bar.append(coverage, subtitles);
  coverage.addEventListener('click', () => (pop.hidden ? showMissing() : close()));

  function close() {
    pop.hidden = true;
    pop.replaceChildren();
    opener?.focus?.({ preventScroll: true });
    opener = null;
  }

  function place(anchor) {
    pop.hidden = false;
    const box = anchor.getBoundingClientRect();
    pop.style.left = `${Math.max(8, Math.min(box.left, innerWidth - pop.offsetWidth - 8))}px`;
    pop.style.top = `${Math.max(8, box.top - pop.offsetHeight - 6)}px`;
    opener = anchor;
    pop.querySelector('button, select')?.focus({ preventScroll: true });
  }

  // Planned shots not played by any clip, each with a way to make it.
  function showMissing() {
    const sequence = getSequence();
    const planned = shots();
    if (!sequence || !planned.length) return;
    const covered = new Set(sequence.primary.map(shotOf).filter(Boolean));
    pop.replaceChildren(el('h4', null, 'Still to make'));
    const missing = planned.filter((shot) => !covered.has(shot.id));
    if (!missing.length) pop.append(el('p', 'muted small', 'Every planned shot is in the film.'));
    const list = el('ul', 'story-missing');
    for (const shot of missing) {
      const li = el('li');
      const text = el('div', 'story-missing-text');
      text.append(el('strong', null, shot.code), el('span', null, shot.description || 'No description'));
      if (shot.line) text.append(el('q', null, shot.line));
      const make = el('button', null, 'Extend into it');
      make.type = 'button';
      make.title = 'Opens Extend after on the clip before this shot in the story, with this shot as the prompt';
      make.addEventListener('click', () => {
        const at = planned.indexOf(shot);
        const earlier = new Set(planned.slice(0, at).map((entry) => entry.id));
        const before = [...sequence.primary].reverse().find((clip) => earlier.has(shotOf(clip))) || sequence.primary[sequence.primary.length - 1];
        close();
        if (!before) return;
        select(before.id);
        openAi('extend-after', before.id, { prompt: promptFor(shot), storyShot: shot.id });
      });
      li.append(text, make);
      list.append(li);
    }
    pop.append(list);
    place(coverage);
  }

  function promptFor(shot) {
    return [shot.prompt || shot.description, shot.line ? `They say: “${shot.line}”` : ''].filter(Boolean).join('\n');
  }

  // A clip's segment: which shot it plays (or none), its line, and actions.
  function showClip(clipId, anchor) {
    const sequence = getSequence();
    const clip = sequence?.primary.find((entry) => entry.id === clipId);
    if (!clip) return;
    const planned = shots();
    const current = shotOf(clip);
    pop.replaceChildren(el('h4', null, 'This clip plays'));
    const picker = document.createElement('select');
    picker.setAttribute('aria-label', 'Storyboard shot this clip plays');
    const none = el('option', null, 'No shot');
    none.value = '';
    picker.append(none);
    for (const shot of planned) {
      const option = el('option', null, `${shot.code} · ${shot.description.slice(0, 60) || 'Shot'}`);
      option.value = shot.id;
      picker.append(option);
    }
    picker.value = current;
    picker.addEventListener('change', async () => {
      await edit([{ op: 'set_clip_story_shot', clip_id: clip.id, shot_id: picker.value }], 'Set story shot');
      close();
    });
    pop.append(picker);
    const shot = planned.find((entry) => entry.id === current);
    if (shot?.line) {
      pop.append(el('q', 'story-line', shot.line));
      const speak = el('button', null, 'Regenerate with this line spoken');
      speak.type = 'button';
      speak.title = 'Opens Regenerate with the line in the prompt and sound on, on a model that makes sound';
      speak.addEventListener('click', () => {
        close();
        openAi('regenerate', clip.id, { prompt: promptFor(shot), audio: true });
      });
      pop.append(speak);
    } else if (shot) {
      pop.append(el('p', 'muted small', 'No spoken line in this shot.'));
    }
    place(anchor);
  }

  function render() {
    const sequence = getSequence();
    if (!sequence) return;
    const scale = getScale();
    const planned = shots();
    const byId = new Map(planned.map((shot) => [shot.id, shot]));
    const items = layout(sequence);
    const seen = new Set();
    for (const item of items) {
      seen.add(item.id);
      let node = nodes.get(item.id);
      if (!node) {
        node = el('button', 'story-seg');
        node.type = 'button';
        node.addEventListener('click', () => showClip(item.id, node));
        nodes.set(item.id, node);
        row.append(node);
      }
      const id = item.clip.id;
      node.onclick = null;
      node.dataset.clipId = id;
      const shot = byId.get(shotOf(item.clip));
      node.style.left = `${item.start * scale}px`;
      node.style.width = `${Math.max(2, item.length * scale)}px`;
      node.classList.toggle('is-empty', !shot);
      node.replaceChildren();
      if (shot) {
        node.append(el('strong', null, shot.code), el('span', null, shot.line ? `“${shot.line}”` : shot.description));
        node.title = `${shot.code} · ${shot.description}${shot.line ? `\n“${shot.line}”` : ''}\nClick to change`;
      } else {
        node.append(el('span', null, '+ Which shot?'));
        node.title = 'Say which storyboard shot this clip plays';
      }
    }
    for (const [id, node] of nodes) {
      if (!seen.has(id)) {
        node.remove();
        nodes.delete(id);
      }
    }
    const covered = new Set(sequence.primary.map(shotOf).filter(Boolean));
    const count = planned.filter((shot) => covered.has(shot.id)).length;
    coverage.textContent = planned.length ? `Story ${count} of ${planned.length}` : 'No storyboard';
    coverage.disabled = !planned.length;
    coverage.title = planned.length ? 'Planned shots the film plays so far. Click to see what is still to make.' : '';
  }

  pop.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Escape') close();
  });
  document.addEventListener('pointerdown', (event) => {
    if (!pop.hidden && !pop.contains(event.target) && event.target !== opener && !opener?.contains?.(event.target)) close();
  }, true);

  return { render, get subtitles() { return box.checked; } };
}
