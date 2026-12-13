// Studio workflow, loaded after studio.html, director.js and editor.js and
// layered over them the way those files layer over each other:
//
// 1. Cast & world is a step of the crew, right after the Writer, instead of
//    its own sidebar tab.
// 2. Image and video generation show a loader: a status pill that stays up
//    whichever tab is open, a spinner over the shot being drawn and on
//    videos being made.
// 3. Image generation no longer locks the page, so every tab keeps working
//    while it runs (video generation already ran in the background).
// 4. A failed video stops being shown once a newer video for the same shot
//    has started or finished.
// 5. Spoken lines (each shot's `dialogue`, in the film's language) appear in
//    the crew, under the shot and in the default video direction.
(() => {
  const style = document.createElement('style');
  style.textContent = `
#generation-loader{position:fixed;right:20px;bottom:20px;z-index:9000;display:flex;align-items:center;gap:10px;max-width:min(440px,calc(100vw - 40px));padding:10px 16px;border-radius:999px;background:#24272d;border:1px solid #f2765666;color:#f4f1eb;font-size:13px;box-shadow:0 12px 36px #0008}
.gen-spinner{display:inline-block;flex-shrink:0;width:16px;height:16px;border-radius:50%;border:2px solid #f2765633;border-top-color:#f27656;animation:gen-spin .8s linear infinite;vertical-align:-3px;margin-right:8px}
#generation-loader .gen-spinner{margin-right:0}
@keyframes gen-spin{to{transform:rotate(360deg)}}
#preview{position:relative}
#preview.is-generating::after,.board-shot.is-generating::after{content:'Creating image…';position:absolute;inset:0;display:grid;place-items:center;background:#17191dcc;color:#f4f1eb;font-size:14px;border-radius:inherit;z-index:2}
#preview.is-generating::before,.board-shot.is-generating::before{content:'';position:absolute;left:50%;top:calc(50% - 34px);width:26px;height:26px;margin-left:-13px;border-radius:50%;border:3px solid #f2765633;border-top-color:#f27656;animation:gen-spin .8s linear infinite;z-index:3}
#preview.is-generating{min-height:220px}
.board-shot{position:relative}
.crew-card.is-working{border-color:#f2765666}
.dialogue-block{margin:10px 0 14px;padding:10px 14px;border-left:2px solid #f27656;background:#f2765610;border-radius:0 10px 10px 0}
.dialogue-block strong{display:block;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#a5abb5;margin-bottom:4px}
.dialogue-block p{margin:2px 0;color:#f4f1eb;white-space:pre-wrap}
#crew-room #cast-world{padding:0;margin-top:8px}
#image-preview{width:min(980px,94vw);max-height:94vh;padding:18px;border-radius:16px;background:#1b1e23;color:#f4f1eb;border:1px solid #34383f}
#image-preview::backdrop{background:#000b}
#image-preview figure{margin:0;display:grid;gap:10px;justify-items:center}
#image-preview figure img{max-width:100%;max-height:72vh;min-width:min(520px,100%);object-fit:contain;border-radius:10px;background:#000}
#image-preview figcaption{font-size:13px;color:#a5abb5}
#image-preview .preview-strip{display:flex;gap:8px;justify-content:center;margin-top:12px;flex-wrap:wrap}
#image-preview .preview-strip button{padding:2px;border-radius:8px;min-height:0;background:#24272d}
#image-preview .preview-strip button[aria-pressed=true]{outline:2px solid #f27656}
#image-preview .preview-strip img{height:56px;display:block;border-radius:6px}
#image-preview .actions{display:flex;justify-content:flex-end;align-items:center;gap:16px;margin-top:14px}
#sheet-dialog img{cursor:zoom-in}
@media (prefers-reduced-motion:reduce){.gen-spinner,#preview.is-generating::before,.board-shot.is-generating::before{animation-duration:2.4s}}
`;
  document.head.append(style);

  // ---- 1. Cast & world inside the crew -------------------------------------------------

  const writerAt = crewRoles.findIndex((role) => role[0] === 'writer');
  crewRoles.splice(writerAt + 1, 0, ['world', 'Cast & world', 'Characters, places & assets', '◉']);
  $('nav-world').hidden = true;
  $('crew-room').append($('cast-world'));

  const showBefore = showFilmSection;
  showFilmSection = function () {
    if (filmSection === 'world') crewRole = 'world';
    else if (crewRole === 'world') crewRole = 'director';
    showBefore();
    const inWorld = Boolean(project) && filmSection === 'world';
    if (inWorld) {
      $('crew-room').hidden = false;
      renderCrew();
    }
    $('crew-output').hidden = inWorld;
    if (project) $('nav-crew').setAttribute('aria-current', filmSection === 'crew' || inWorld ? 'page' : 'false');
  };

  const statusBefore = crewStatus;
  crewStatus = function (key) {
    if (key !== 'world') return statusBefore(key);
    if (project?.status === 'awaiting_approval') return 'Needs your approval';
    if (project?.status === 'complete' || shots().length) return 'Approved';
    return statusBefore('designer');
  };

  const renderCrewBefore = renderCrew;
  renderCrew = function () {
    renderCrewBefore();
    [...$('crew-roster').children].forEach((button, index) => {
      const key = crewRoles[index]?.[0];
      if (!key) return;
      if (key === 'world') button.setAttribute('aria-pressed', String(filmSection === 'world'));
      button.onclick = () => {
        if (key === 'world') {
          switchFilmSection('world');
        } else if (filmSection === 'world') {
          crewRole = key;
          switchFilmSection('crew');
        } else {
          crewRole = key;
          renderCrew();
        }
      };
    });
    addCrewDialogue();
  };

  // ---- 5. Dialogue ---------------------------------------------------------------------

  function speakerName(speaker) {
    const people = project?.project?.bible?.characters || [];
    const match = people.find((c) => c.id === speaker || c.name === speaker);
    return match?.name || speaker || 'Voice';
  }

  function dialogueLines(shot) {
    return (shot?.dialogue || []).map((d) => `${speakerName(d.speaker)}: “${d.line}”`);
  }

  function dialogueBlock(lines) {
    const block = crewEl('div', undefined, 'dialogue-block');
    block.append(crewEl('strong', 'Dialogue'));
    for (const line of lines) block.append(crewEl('p', line));
    return block;
  }

  function addCrewDialogue() {
    if (!project?.project) return;
    const cards = [...$('crew-output').querySelectorAll('.crew-card')];
    const byTitle = (title) => cards.find((card) => card.querySelector('h3')?.textContent === title);
    if (crewRole === 'cinematography') {
      for (const shot of shots()) {
        const lines = dialogueLines(shot);
        const card = byTitle(friendlyShot(shot.id));
        if (card && lines.length) card.querySelector('h3').after(dialogueBlock(lines));
      }
    }
    if (crewRole === 'writer') {
      project.project.scenes.forEach((scene, index) => {
        const lines = scene.shots.flatMap(dialogueLines);
        const card = cards.find((c) => c.querySelector('h3')?.textContent.startsWith(`Scene ${index + 1} · `));
        if (card && lines.length) card.querySelector('h3').nextElementSibling?.after(dialogueBlock(lines));
      });
    }
  }

  function showShotDialogue() {
    const host = $('shot-description');
    host.parentElement.querySelector('.shot-dialogue')?.remove();
    const lines = viewMode === 'image' ? dialogueLines(currentShot()) : [];
    if (lines.length) {
      const block = dialogueBlock(lines);
      block.classList.add('shot-dialogue');
      host.after(block);
    }
  }

  // The default video direction ends with the lines to speak, so a model that
  // makes sound gives the characters their words in the film's language.
  function withDialogue(prompt, shot) {
    const lines = dialogueLines(shot);
    if (!lines.length || shot.dialogue.some((d) => prompt.includes(d.line))) return prompt;
    const language = project?.creative_brief?.language;
    const heading = language && language !== 'No dialogue' ? `Dialogue, spoken in ${language}:` : 'Dialogue:';
    return `${prompt.trim()}\n\n${heading}\n${lines.join('\n')}`;
  }

  const loadVideoViewBefore = loadVideoView;
  loadVideoView = async function () {
    await loadVideoViewBefore.apply(this, arguments);
    const shot = currentShot();
    if (viewMode !== 'video' || !shot || videoDrafts?.[shot.id]?.prompt) return;
    const prompt = $('prompt').value;
    const next = withDialogue(prompt, shot);
    if (next !== prompt) $('prompt').value = next;
  };

  // ---- 2 & 3. Generation in the background, with a loader -----------------------------

  const imageJobs = new Map(); // shot id -> project id, while its image is being made
  const loader = document.createElement('div');
  loader.id = 'generation-loader';
  loader.setAttribute('role', 'status');
  loader.setAttribute('aria-live', 'polite');
  loader.hidden = true;
  loader.innerHTML = '<span class="gen-spinner" aria-hidden="true"></span><span class="gen-text"></span>';
  document.body.append(loader);

  const ACTIVE = ['queued', 'running', 'submitting'];
  let knownVideos = new Map(); // video id -> status, to announce when one finishes

  function runningVideos() {
    if (!project) return [];
    return (filmMedia || []).filter((i) => i.kind === 'video' && ACTIVE.includes(i.status));
  }

  function updateLoader() {
    const id = project?.id;
    const images = [...imageJobs].filter(([, p]) => p === id).map(([shot]) => shot);
    const videos = runningVideos();
    const parts = [];
    if (images.length) parts.push(images.length === 1 ? `Creating the image for ${friendlyShot(images[0])}…` : `Creating ${images.length} images…`);
    if (videos.length) parts.push(videos.length === 1 ? `Creating a video for ${friendlyShot(videos[0].shot_id)}…` : `Creating ${videos.length} videos…`);
    loader.hidden = !parts.length;
    loader.querySelector('.gen-text').textContent = parts.join(' · ');
    $('preview').classList.toggle('is-generating', viewMode === 'image' && imageJobs.get(shotId) === id && Boolean(id));
    for (const card of document.querySelectorAll('.board-shot')) {
      const shot = card.dataset.shotId;
      card.classList.toggle('is-generating', Boolean(shot) && imageJobs.get(shot) === id);
    }
    announceVideos();
  }

  function announceVideos() {
    const now = new Map((filmMedia || []).filter((i) => i.kind === 'video').map((i) => [i.id, i.status]));
    for (const [videoId, status] of now) {
      const before = knownVideos.get(videoId);
      if (before && ACTIVE.includes(before) && !ACTIVE.includes(status)) {
        const item = filmMedia.find((i) => i.id === videoId);
        notify(status === 'complete' ? `The video for ${friendlyShot(item.shot_id)} is ready.` : `The video for ${friendlyShot(item.shot_id)} did not finish: ${item.error || status}.`);
      }
    }
    knownVideos = now;
  }

  // Keep polling video jobs whichever tab is open, so the loader stays true.
  let videoPoll = null;
  function pollVideos() {
    clearTimeout(videoPoll);
    videoPoll = null;
    if (!project || !runningVideos().length) return;
    const id = project.id;
    videoPoll = setTimeout(async () => {
      try {
        const data = await api('/api/projects/' + id + '/videos');
        if (project?.id !== id) return;
        const changed = JSON.stringify(filmMedia) !== JSON.stringify(data.items);
        filmMedia = data.items;
        if (changed && filmSection === 'shots' && viewMode === 'video') renderProjectVideos();
      } catch {
        // try again on the next tick
      }
      updateLoader();
      pollVideos();
    }, 2500);
  }
  setInterval(() => {
    updateLoader();
    if (runningVideos().length && !videoPoll) pollVideos();
  }, 1000);
  const startMediaPollBefore = startMediaPoll;
  startMediaPoll = function () {
    startMediaPollBefore();
    videoPoll = null;
    pollVideos();
  };

  function lockGenerateButtons() {
    const id = project?.id;
    const imageRunning = [...imageJobs.values()].some((p) => p === id);
    if (viewMode === 'image' && imageRunning) {
      $('generate-image').disabled = true;
      $('generate-image').textContent = imageJobs.get(shotId) === id ? 'Generating…' : 'Generate ✦';
      $('generate-image').title = 'One image at a time per film: wait for the current one to finish.';
    } else if (viewMode === 'image') {
      $('generate-image').title = '';
    }
    for (const button of [$('generate-board'), $('board-create-all')]) if (button) button.disabled = button.disabled || imageRunning;
  }

  const renderBefore = render;
  render = function () {
    renderBefore();
    if (!project) return;
    showShotDialogue();
    lockGenerateButtons();
    updateLoader();
  };
  const applyViewBefore = applyView;
  applyView = function () {
    applyViewBefore();
    if (!project) return;
    showShotDialogue();
    lockGenerateButtons();
    updateLoader();
  };
  const renderBoardBefore = renderFilmBoard;
  renderFilmBoard = function () {
    renderBoardBefore();
    // Tag each card with its shot so the loader can mark the one being drawn.
    const cards = [...$('film-board-grid').querySelectorAll('.board-shot')];
    shots().forEach((shot, index) => cards[index] && (cards[index].dataset.shotId = shot.id));
    lockGenerateButtons();
    updateLoader();
  };

  // Make images for `jobs` ([{shot, body}]) one after another without locking
  // the page. Refreshes the film after each one, wherever the user is.
  async function generateImages(jobs, { single }) {
    if (!project || !jobs.length) return;
    const id = project.id;
    for (const job of jobs) imageJobs.set(job.shot, id);
    updateLoader();
    lockGenerateButtons();
    if (!(await saveDraft())) {
      for (const job of jobs) imageJobs.delete(job.shot);
      updateLoader();
      render();
      return;
    }
    render();
    let failed = false;
    try {
      for (const job of jobs) {
        const result = await api('/api/projects/' + id + '/shots/' + job.shot + '/images', 'POST', job.body);
        imageJobs.delete(job.shot);
        if (project?.id === id) {
          const fresh = await api('/api/projects/' + id);
          if (project?.id === id) {
            project = fresh;
            if (shotId === job.shot) versionId = result.frames?.at(-1)?.version_id || versionId;
            render();
          }
        }
        if (result.failed) {
          failed = true;
          break;
        }
      }
      if (project?.id === id) {
        if (failed) notify(single ? 'That image could not be created. Your earlier versions are saved.' : 'Stopped after an image could not be created. Finished images are saved.');
        else notify(single ? `The image for ${friendlyShot(jobs[0].shot)} is ready.` : 'All shot images are ready.');
      }
    } catch (error) {
      report(error);
    } finally {
      for (const job of jobs) imageJobs.delete(job.shot);
      if (project?.id === id) {
        try {
          project = await api('/api/projects/' + id);
        } catch (error) {
          report(error);
        }
        render();
      }
      updateLoader();
    }
  }

  const generateBefore = $('generate-image').onclick;
  $('generate-image').onclick = async (event) => {
    if (viewMode !== 'image') {
      $('video-message').textContent = '';
      await generateBefore.call($('generate-image'), event);
      startMediaPoll();
      return;
    }
    if (!$('prompt').value.trim()) {
      report(Error('Enter an image prompt first'));
      return;
    }
    if ([...imageJobs.values()].includes(project.id)) return;
    generateImages([{ shot: shotId, body: { ...shotSettings(), prompt: $('prompt').value } }], { single: true });
  };

  $('generate-board').onclick = () => {
    if (!project || [...imageJobs.values()].includes(project.id)) return;
    const jobs = shots().map((shot) => {
      const settings = project.image_settings?.[shot.id] || { model: 'offline', options: {}, reference_ids: [], variations: 1 };
      const prompt = project.draft_prompts[shot.id] ?? (shot.image_prompt || 'Opening still frame. ' + shot.description);
      return { shot: shot.id, body: { ...settings, prompt } };
    });
    versionId = null;
    generateImages(jobs, { single: false });
  };

  // ---- 4. Old failures give way to newer attempts --------------------------------------

  const renderVideosBefore = renderProjectVideos;
  renderProjectVideos = function () {
    const all = filmMedia;
    const mine = all.filter((i) => i.kind === 'video' && i.shot_id === shotId);
    const newest = Math.max(0, ...mine.filter((i) => i.status !== 'failed').map((i) => i.created || 0));
    filmMedia = all.filter((i) => !(i.kind === 'video' && i.shot_id === shotId && i.status === 'failed' && (i.created || 0) < newest));
    try {
      renderVideosBefore();
    } finally {
      filmMedia = all;
    }
    for (const card of $('video-library').querySelectorAll('.crew-card')) {
      if (card.querySelector('h3')?.textContent === 'Creating video…' && !card.querySelector('.gen-spinner')) {
        card.classList.add('is-working');
        card.querySelector('h3').prepend(Object.assign(document.createElement('span'), { className: 'gen-spinner', ariaHidden: 'true' }));
      }
    }
    updateLoader();
  };

  // ---- 6. Preview a generated reference image ------------------------------------------

  const preview = document.createElement('dialog');
  preview.id = 'image-preview';
  preview.setAttribute('aria-label', 'Image preview');
  preview.innerHTML = '<figure><img alt=""><figcaption></figcaption></figure><div class="preview-strip" hidden></div>'
    + '<div class="actions"><a class="preview-open" target="_blank" rel="noopener">Open full size</a><button type="button" class="primary preview-close">Close</button></div>';
  document.body.append(preview);
  preview.querySelector('.preview-close').onclick = () => preview.close();
  preview.addEventListener('click', (event) => {
    if (event.target === preview) preview.close(); // a click on the backdrop
  });

  function referenceUrl(ref) {
    return '/api/projects/' + project.id + '/references/' + ref.id;
  }

  function showPreview(images, index = 0, heading = '') {
    if (!images.length) return;
    const strip = preview.querySelector('.preview-strip');
    const pick = (i) => {
      const image = images[i];
      preview.querySelector('img').src = image.url;
      preview.querySelector('img').alt = image.name || 'Generated image';
      preview.querySelector('figcaption').textContent = [heading, image.name].filter(Boolean).join(' · ');
      preview.querySelector('.preview-open').href = image.url;
      [...strip.children].forEach((b, k) => b.setAttribute('aria-pressed', String(k === i)));
    };
    strip.replaceChildren(...images.map((image, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('aria-label', image.name || `Image ${i + 1}`);
      const img = document.createElement('img');
      img.src = image.url;
      img.alt = '';
      b.append(img);
      b.onclick = () => pick(i);
      return b;
    }));
    strip.hidden = images.length < 2;
    pick(index);
    if (!preview.open) preview.showModal();
  }

  // After a reference image is generated, show what came back.
  function previewNewReferences(before, heading) {
    const added = (project?.image_references || []).filter((ref) => !before.has(ref.id));
    showPreview(added.map((ref) => ({ url: referenceUrl(ref), name: ref.name })), 0, heading);
  }

  const characterStageBefore = generateCharacterStage;
  generateCharacterStage = async function (view) {
    if (characterGenerating) return;
    const before = new Set((project?.image_references || []).map((ref) => ref.id));
    await characterStageBefore.call(this, view);
    previewNewReferences(before, 'New image');
  };

  const sheetGenerateBefore = $('sheet-generate').onclick;
  $('sheet-generate').onclick = async (event) => {
    const before = new Set((project?.image_references || []).map((ref) => ref.id));
    await sheetGenerateBefore.call($('sheet-generate'), event);
    previewNewReferences(before, 'New reference image');
  };

  // Any reference image in a sheet opens the same preview when clicked.
  $('sheet-dialog').addEventListener('click', (event) => {
    const img = event.target.closest('img');
    if (!img || !img.src || img.closest('#image-preview')) return;
    event.preventDefault(); // a thumbnail inside a label would otherwise toggle its checkbox
    showPreview([{ url: img.src, name: img.alt }]);
  });

  if (project) render();
})();
