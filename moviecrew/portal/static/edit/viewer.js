// The viewer: the canvas box (aspect and fit from the sequence's canvas),
// timecode, transport buttons, and the "preparing" / error overlay. It
// never touches a <video> directly; the transport owns them.

import { aspectValue, formatTimecode } from './model.js';

export function createViewer({ elements, transport, media, getSequence }) {
  const { stage, canvas, overlay, message, retry, timecode, mode, play, stepBack, stepForward, duration } = elements;
  let aspect = 16 / 9;
  let shown = null; // last 'display' event from the transport

  function layout() {
    const width = stage.clientWidth - 20;
    const height = stage.clientHeight - 20;
    if (width <= 0 || height <= 0) return;
    let w = width;
    let h = width / aspect;
    if (h > height) {
      h = height;
      w = height * aspect;
    }
    canvas.style.width = `${Math.floor(w)}px`;
    canvas.style.height = `${Math.floor(h)}px`;
  }

  new ResizeObserver(layout).observe(stage);

  function setCanvas(canvasSpec) {
    aspect = aspectValue(canvasSpec.aspect_ratio);
    canvas.classList.toggle('fit-cover', canvasSpec.fit === 'cover');
    layout();
  }

  function showOverlay(text, { error = false, retryId = null } = {}) {
    overlay.hidden = false;
    overlay.classList.toggle('is-error', error);
    message.textContent = text;
    retry.hidden = !retryId;
    retry.dataset.mediaId = retryId || '';
  }

  function updateOverlay() {
    const sequence = getSequence();
    if (!sequence || !sequence.primary.length) {
      showOverlay('Nothing to show yet: the storyline is empty.');
      return;
    }
    if (!shown) {
      overlay.hidden = true;
      return;
    }
    if (shown.ready) {
      overlay.hidden = true;
      return;
    }
    const state = media.state(shown.mediaId);
    if (state.status === 'failed') {
      showOverlay(`This clip could not be prepared for editing. ${state.error || ''}`.trim(), { error: true, retryId: shown.mediaId });
    } else if (state.status === 'unavailable') {
      showOverlay(state.error || 'This clip is not available.', { error: true });
    } else if (state.status === 'ready') {
      // Ready, and the transport is loading it.
      overlay.hidden = true;
    } else {
      showOverlay('Preparing clip… Editing proxies are built once per clip; this can take a few seconds.');
    }
  }

  function updateTimecode() {
    const sequence = getSequence();
    if (!sequence) return;
    const skimming = transport.previewFrame !== null;
    const frame = skimming ? transport.previewFrame : transport.playhead;
    timecode.textContent = formatTimecode(frame, sequence.rate);
    timecode.classList.toggle('is-skimming', skimming);
    const speed = transport.speed;
    mode.textContent = skimming ? 'Skimming' : speed === 0 ? '' : speed > 0 ? (speed === 1 ? 'Playing' : `${speed}×`) : `Reverse ${-speed}×`;
  }

  function updateState() {
    const playing = transport.playing;
    play.classList.toggle('is-playing', playing);
    play.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    updateTimecode();
  }

  function updateDuration() {
    const sequence = getSequence();
    if (!sequence) return;
    duration.textContent = `Length ${formatTimecode(transport.duration, sequence.rate)}`;
  }

  transport.on('playhead', updateTimecode);
  transport.on('state', updateState);
  transport.on('display', (detail) => {
    shown = detail;
    updateOverlay();
  });
  transport.on('waiting', (detail) => {
    shown = { mediaId: detail.mediaId, ready: false };
    updateOverlay();
  });

  play.addEventListener('click', () => transport.toggle());
  stepBack.addEventListener('click', () => transport.step(-1));
  stepForward.addEventListener('click', () => transport.step(1));
  retry.addEventListener('click', () => {
    const id = retry.dataset.mediaId;
    if (id) media.retry(id);
  });

  return {
    setCanvas,
    refresh() {
      updateOverlay();
      updateState();
      updateDuration();
    },
    mediaChanged(id) {
      if (shown && shown.mediaId === id) updateOverlay();
    },
  };
}
