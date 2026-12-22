// Import video: put your own clip straight onto the timeline. The file goes
// to the server's upload route (the same one the studio's "Or add an existing
// clip" uses), filed under the selected clip's storyboard shot, or the film's
// first shot. Once the server has prepared it, it goes in after the selected
// clip, or at the end of the film.

const POLL_MS = 2000;
const STOPPED = ['failed', 'uncertain', 'waiting'];

export function createImport({ project, button, file, getSequence, getSelected, getItem, firstShotId, loadVideos, framesFor, insertAfter, setStatus }) {
  const base = `/api/projects/${encodeURIComponent(project)}`;

  function shotFor(selected) {
    const clip = getSequence()?.primary.find((entry) => entry.id === selected);
    const take = clip?.takes?.[clip.active];
    return (take && getItem(take.media_id)?.shot_id) || firstShotId();
  }

  async function finished(id) {
    for (;;) {
      const response = await fetch(`${base}/videos`);
      const body = await response.json().catch(() => null);
      const item = body?.items?.find((entry) => entry.id === id);
      if (!item) throw new Error('The imported video is no longer on the server.');
      if (item.status === 'complete') return item;
      if (STOPPED.includes(item.status)) throw new Error(item.error || 'That video could not be prepared.');
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  }

  button.addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const picked = file.files[0];
    file.value = '';
    if (!picked) return;
    const selected = getSelected();
    const shot = shotFor(selected);
    if (!shot) {
      setStatus('This film has no storyboard shots yet, so there is nowhere to file the video.', 'error');
      return;
    }
    button.disabled = true;
    setStatus(`Uploading ${picked.name}…`);
    try {
      const response = await fetch(`${base}/shots/${encodeURIComponent(shot)}/upload-video`, {
        method: 'POST',
        headers: { 'Content-Type': picked.type || 'application/octet-stream' },
        body: picked,
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error((body && (typeof body.detail === 'string' ? body.detail : body.error)) || 'That video could not be added.');
      setStatus(`Preparing ${picked.name}…`);
      await finished(body.id);
      await loadVideos();
      const frames = framesFor(body.id);
      if (!frames) return;
      if (await insertAfter(selected, body.id, frames)) setStatus(`${picked.name} is in the film. It is also in Media.`);
    } catch (error) {
      setStatus(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  });
}
