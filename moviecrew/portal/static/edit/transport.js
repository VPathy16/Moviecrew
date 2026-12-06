// The one owner of playback: playhead, play/pause, shuttle speed, and the
// two players that show the picture. Nothing else in the page starts,
// stops or seeks a player; the viewer and timeline only call this API and
// listen to its events.
//
// Players come from an injected factory and implement a small interface
// (see `createVideoPlayer` for the real one over <video>, and the fake in
// tests/js/transport.test.mjs):
//
//   load(url)                 show this proxy (no-op when unchanged; null unloads)
//   seek(frame) -> Promise    park on source frame `frame`, paused, ready to show
//   cue(frame)  -> Promise    park at the start of `frame`, ready to *play* from it
//   play() -> Promise, pause()
//   setRate(rate)             playback rate, > 0
//   setVolume(linear, muted)  linear gain (may exceed 1)
//   setVisible(visible)
//   onFrame(cb)               cb({frame, displayTime}) per presented frame while playing;
//                             `frame` is the proxy (= source) frame, `displayTime` the
//                             clock time it reached the screen
//   url                       the loaded url, or null
//
// Two players form a pool: the *active* one shows the current clip; the
// *standby* one is loaded with the next clip's proxy and already cued at
// its in-point. At a cut the standby becomes visible and starts playing and
// the old active one becomes the standby for the clip after. See `cut()`.
//
// The timeline frame is always derived from the frame a player reports as
// presented (`requestVideoFrameCallback` in the real player), never from
// `timeupdate`.

import {
  activeTake,
  clampFrame,
  clipAt,
  clipStarts,
  duration,
  frameMs,
  gainToLinear,
} from './model.js';

export const MAX_SPEED = 8;

const defaultClock = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),
};

/**
 * @param createPlayer   () => player, called twice
 * @param resolveSource  (mediaId) => proxy url, or null while it is not ready
 * @param clock          {now, setTimeout, clearTimeout}; milliseconds
 */
export function createTransport({ createPlayer, resolveSource, clock = defaultClock }) {
  const players = [createPlayer(), createPlayer()];
  let activeSlot = 0;
  const active = () => players[activeSlot];
  const standby = () => players[1 - activeSlot];

  let sequence = { rate: { num: 24, den: 1 }, primary: [], lanes: [] };
  let starts = [];
  let total = 0;
  let playhead = 0;
  let speed = 0; // 0 paused; 1, 2, 4, 8 forward; -1, -2, -4, -8 reverse
  let previewFrame = null; // a skimmed timeline frame, or null
  let previewSource = null; // {mediaId, frame} shown during a trim drag, or null
  // The clip the active player is playing (forward play only).
  let current = null; // {index, id, mediaId, sourceIn, sourceOut, start}
  // What the standby player is cued for: {mediaId, frame, url, ready, promise}.
  let primed = null;
  let generation = 0; // bumped whenever an async step's result may be stale
  let cutTimer = null;
  let reverseTimer = null;
  let reverseOrigin = null; // {frame, time} reverse play started from
  let displayToken = 0;
  let displayBusy = false;
  let displayWanted = null;
  let shown = null; // {mediaId, frame, ready}: what the picture should show now
  const listeners = new Map();

  function on(type, fn) {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(fn);
    return () => listeners.get(type).delete(fn);
  }

  function emit(type, detail) {
    for (const fn of [...(listeners.get(type) || [])]) fn(detail);
  }

  function emitState() {
    emit('state', { playing: speed !== 0, speed, playhead, duration: total, previewing: previewFrame !== null });
  }

  function setPlayhead(frame) {
    if (frame === playhead) return;
    playhead = frame;
    emit('playhead', playhead);
  }

  function rate() {
    return sequence.rate;
  }

  function clipVolume(clip) {
    return { linear: gainToLinear(clip.gain_db || 0), muted: Boolean(clip.mute) };
  }

  function applyVolume(player, clip) {
    if (!clip) {
      player.setVolume(0, true);
      return;
    }
    const { linear, muted } = clipVolume(clip);
    player.setVolume(linear, muted);
  }

  function showing(mediaId, frame, ready) {
    const next = { mediaId, frame, ready };
    if (!shown || shown.mediaId !== mediaId || shown.frame !== frame || shown.ready !== ready) {
      shown = next;
      emit('display', next);
    }
  }

  // ---- paused display: seek the active player to one frame -----------------

  // Show `target` ({mediaId, frame}) on the active player while not playing.
  // Seeks are coalesced: while one is in flight only the latest request is
  // remembered, so scrubbing never builds a backlog.
  function display(target) {
    displayWanted = target;
    if (displayBusy) return;
    pump();
  }

  async function pump() {
    while (displayWanted) {
      const target = displayWanted;
      displayWanted = null;
      if (speed > 0) return;
      const token = ++displayToken;
      if (!target) return;
      const url = resolveSource(target.mediaId);
      if (!url) {
        showing(target.mediaId, target.frame, false);
        continue;
      }
      // If the standby already holds this media, use it rather than reloading.
      if (active().url !== url && standby().url === url) swapSlots();
      const player = active();
      player.load(url);
      player.setVolume(0, true);
      displayBusy = true;
      try {
        await player.seek(target.frame);
      } catch {
        // A failed seek leaves the previous picture; the next request retries.
      } finally {
        displayBusy = false;
      }
      if (token !== displayToken || speed > 0) continue;
      player.setVisible(true);
      standby().setVisible(false);
      showing(target.mediaId, target.frame, true);
    }
  }

  function swapSlots() {
    activeSlot = 1 - activeSlot;
    // The primed standby is now the active player; nothing is primed.
    primed = null;
  }

  function targetFor(frame) {
    const hit = clipAt(sequence, frame);
    if (!hit) return null;
    return { mediaId: activeTake(hit.clip).media_id, frame: hit.sourceFrame, hit };
  }

  function redisplay() {
    if (speed !== 0) return;
    let target = null;
    if (previewSource) target = previewSource;
    else target = targetFor(previewFrame ?? playhead);
    if (!target) {
      displayWanted = null;
      displayToken += 1;
      for (const player of players) player.setVisible(false);
      shown = null;
      emit('display', null);
      return;
    }
    display({ mediaId: target.mediaId, frame: target.frame });
  }

  // ---- forward play ----------------------------------------------------------

  // Cue the standby player at the in-point of clip `index`, if there is one.
  function prime(index) {
    const clip = sequence.primary[index];
    if (!clip) {
      primed = null;
      return;
    }
    const take = activeTake(clip);
    const url = resolveSource(take.media_id);
    if (primed && primed.mediaId === take.media_id && primed.frame === take.source_in && primed.url === url && url) return;
    const player = standby();
    player.pause();
    player.setVisible(false);
    player.setVolume(0, true);
    if (!url) {
      primed = { mediaId: take.media_id, frame: take.source_in, url: null, ready: false, promise: Promise.resolve() };
      return;
    }
    player.load(url);
    const entry = { mediaId: take.media_id, frame: take.source_in, url, ready: false, promise: null };
    entry.promise = player.cue(take.source_in).then(
      () => {
        entry.ready = true;
      },
      () => {
        entry.ready = false;
      },
    );
    primed = entry;
  }

  function describe(index) {
    const clip = sequence.primary[index];
    const take = activeTake(clip);
    return { index, id: clip.id, mediaId: take.media_id, sourceIn: take.source_in, sourceOut: take.source_out, start: starts[index] };
  }

  // Start the active player on clip `index` at `sourceFrame`, then play.
  async function startAt(index, sourceFrame) {
    const g = ++generation;
    clearCutTimer();
    const info = describe(index);
    const url = resolveSource(info.mediaId);
    if (!url) {
      // The proxy is still being prepared: stop here and say so.
      stopPlaying();
      showing(info.mediaId, sourceFrame, false);
      emit('waiting', { mediaId: info.mediaId });
      return;
    }
    if (active().url !== url && standby().url === url && primed && primed.frame === sourceFrame) {
      // The standby is already cued exactly here.
      swapSlots();
    }
    const player = active();
    player.load(url);
    applyVolume(player, sequence.primary[index]);
    current = info;
    try {
      await player.cue(sourceFrame);
    } catch {
      if (g === generation) stopPlaying();
      return;
    }
    if (g !== generation || speed <= 0) return;
    player.setVisible(true);
    standby().setVisible(false);
    showing(info.mediaId, sourceFrame, true);
    prime(index + 1);
    player.setRate(speed);
    try {
      await player.play();
    } catch {
      if (g === generation) stopPlaying();
    }
  }

  function clearCutTimer() {
    if (cutTimer !== null) {
      clock.clearTimeout(cutTimer);
      cutTimer = null;
    }
  }

  // A presented frame from either player. Only the active player, during
  // forward play, moves the playhead.
  function onFrame(player, { frame, displayTime }) {
    if (speed <= 0 || player !== active() || !current || cutTimer !== null) return;
    if (frame < current.sourceIn) return; // a stale frame from before the cue
    const timeline = current.start + (frame - current.sourceIn);
    if (frame < current.sourceOut - 1) {
      setPlayhead(timeline);
      showing(current.mediaId, frame, true);
      return;
    }
    // The last frame of the clip (or later, if a callback was missed).
    player.pause(); // hold this picture; the next source frame is not in the cut
    if (frame === current.sourceOut - 1) {
      setPlayhead(timeline);
      showing(current.mediaId, frame, true);
      const due = displayTime + frameMs(rate()) / speed;
      cutTimer = clock.setTimeout(() => {
        cutTimer = null;
        cut();
      }, Math.max(0, due - clock.now()));
    } else {
      // Overshoot: the frame after the out-point already reached the screen.
      emit('overshoot', { clipId: current.id, frames: frame - (current.sourceOut - 1) });
      cut();
    }
  }

  // Hand over from the active player to the primed standby at a cut.
  function cut() {
    if (speed <= 0 || !current) return;
    const next = current.index + 1;
    if (next >= sequence.primary.length) {
      // End of the film: stop on its last frame.
      setPlayhead(Math.max(0, total - 1));
      stopPlaying();
      emit('ended', { playhead });
      return;
    }
    const info = describe(next);
    const url = resolveSource(info.mediaId);
    if (primed && primed.ready && primed.mediaId === info.mediaId && primed.frame === info.sourceIn && primed.url === url) {
      const incoming = standby();
      const outgoing = active();
      applyVolume(incoming, sequence.primary[next]);
      incoming.setRate(speed);
      incoming.setVisible(true);
      outgoing.setVisible(false);
      outgoing.setVolume(0, true);
      swapSlots();
      current = info;
      setPlayhead(info.start);
      showing(info.mediaId, info.sourceIn, true);
      incoming.play().catch(() => stopPlaying());
      prime(next + 1);
      return;
    }
    // Not primed (or not ready yet): the slow path, which holds the last
    // frame until the next clip's first frame is decoded.
    setPlayhead(info.start);
    startAt(next, info.sourceIn);
  }

  function stopPlaying() {
    generation += 1;
    clearCutTimer();
    stopReverse();
    const wasPlaying = speed !== 0;
    speed = 0;
    current = null;
    for (const player of players) player.pause();
    if (wasPlaying) emitState();
  }

  // ---- reverse play: timed stepping ------------------------------------------

  function stopReverse() {
    if (reverseTimer !== null) {
      clock.clearTimeout(reverseTimer);
      reverseTimer = null;
    }
    reverseOrigin = null;
  }

  function reverseTick() {
    reverseTimer = null;
    if (speed >= 0 || !reverseOrigin) return;
    const elapsed = clock.now() - reverseOrigin.time;
    const frame = Math.max(0, reverseOrigin.frame - Math.floor((elapsed * -speed) / frameMs(rate()) + 1e-6));
    setPlayhead(frame);
    const target = targetFor(frame);
    if (target) display({ mediaId: target.mediaId, frame: target.frame });
    if (frame <= 0) {
      stopPlaying();
      emit('ended', { playhead });
      return;
    }
    reverseTimer = clock.setTimeout(reverseTick, frameMs(rate()) / -speed);
  }

  function startReverse() {
    stopReverse();
    reverseOrigin = { frame: playhead, time: clock.now() };
    reverseTimer = clock.setTimeout(reverseTick, frameMs(rate()) / -speed);
  }

  // ---- speed changes ------------------------------------------------------------

  function setSpeed(next) {
    const before = speed;
    if (next === before) return;
    if (next === 0) {
      stopPlaying();
      redisplay();
      return;
    }
    if (total === 0) return;
    if (next > 0 && playhead >= total - 1) {
      // Play starts from the playhead; at the last frame there is nothing left to play.
      emit('ended', { playhead });
      return;
    }
    if (next < 0 && playhead <= 0) return;
    previewFrame = null;
    previewSource = null;
    if (before > 0 && next > 0) {
      // Faster or slower forward play: the same players carry on.
      speed = next;
      active().setRate(speed);
      emitState();
      return;
    }
    // Starting, or changing direction.
    if (before !== 0) stopPlaying();
    speed = next;
    emitState();
    if (speed > 0) {
      const hit = clipAt(sequence, playhead);
      if (hit) startAt(hit.index, hit.sourceFrame);
    } else {
      for (const player of players) player.pause();
      startReverse();
    }
  }

  // ---- public API ---------------------------------------------------------------

  function setSequence(next) {
    const previous = current;
    const previousSequence = sequence;
    sequence = next;
    starts = clipStarts(sequence);
    total = duration(sequence);
    if (speed > 0 && previous) {
      // Keep playing the same picture if the clip that is playing survived
      // the edit with this frame still inside it; only its position moves.
      const index = sequence.primary.findIndex((clip) => clip.id === previous.id);
      const sourceFrame = previous.sourceIn + (playhead - previous.start);
      const clip = sequence.primary[index];
      const take = clip && activeTake(clip);
      if (take && take.media_id === previous.mediaId && sourceFrame >= take.source_in && sourceFrame < take.source_out) {
        current = describe(index);
        applyVolume(active(), clip);
        setPlayhead(current.start + (sourceFrame - take.source_in));
        if (cutTimer !== null && sourceFrame < take.source_out - 1) {
          // The clip was lengthened under a pending cut: keep playing it.
          clearCutTimer();
          active().play().catch(() => stopPlaying());
        }
        prime(index + 1);
        emitState();
        return;
      }
      // Otherwise carry on from the same timeline frame in the new film.
      const frame = clampFrame(sequence, playhead);
      setPlayhead(frame);
      const hit = clipAt(sequence, frame);
      if (!hit) {
        stopPlaying();
        redisplay();
        return;
      }
      startAt(hit.index, hit.sourceFrame);
      emitState();
      return;
    }
    if (speed < 0 && previousSequence !== sequence) {
      stopPlaying();
    }
    setPlayhead(clampFrame(sequence, playhead));
    primed = null;
    emitState();
    redisplay();
    const hit = clipAt(sequence, playhead);
    if (hit) prime(hit.index + 1);
  }

  function seek(frame) {
    const target = clampFrame(sequence, frame);
    const resume = speed;
    if (speed !== 0) stopPlaying();
    setPlayhead(target);
    if (resume !== 0) setSpeed(resume);
    if (speed === 0) {
      redisplay();
      const hit = clipAt(sequence, playhead);
      if (hit) prime(hit.index + 1);
      emitState();
    }
  }

  function step(n) {
    if (speed !== 0) stopPlaying();
    seek(playhead + n);
  }

  function play() {
    setSpeed(1);
  }

  function pause() {
    setSpeed(0);
  }

  function toggle() {
    if (speed !== 0) pause();
    else play();
  }

  /**
   * J/K/L: `direction` +1 (L), -1 (J) or 0 (K). L from pause or reverse plays
   * forward at 1x and each further L doubles up to MAX_SPEED; J does the
   * same backwards; K stops.
   */
  function shuttle(direction) {
    if (direction === 0) setSpeed(0);
    else if (direction > 0) setSpeed(speed <= 0 ? 1 : Math.min(speed * 2, MAX_SPEED));
    else setSpeed(speed >= 0 ? -1 : Math.max(speed * 2, -MAX_SPEED));
  }

  /** Skimming: show timeline frame `frame` without moving the playhead. Ignored while playing. */
  function preview(frame) {
    if (speed !== 0) return;
    previewSource = null;
    previewFrame = clampFrame(sequence, frame);
    redisplay();
    emitState();
  }

  /** Show a source frame of a media item (the edge frame during a trim drag). */
  function previewMedia(mediaId, frame) {
    if (speed !== 0) return;
    previewSource = { mediaId, frame };
    redisplay();
  }

  /** Stop skimming: the picture returns to the playhead's frame. */
  function endPreview() {
    if (previewFrame === null && previewSource === null) return;
    previewFrame = null;
    previewSource = null;
    redisplay();
    emitState();
  }

  /** Call when a proxy has become ready (or failed) so the picture and cue catch up. */
  function sourcesChanged() {
    if (speed > 0) {
      const index = current ? current.index : -1;
      if (index >= 0) prime(index + 1);
      return;
    }
    primed = null;
    redisplay();
    const hit = clipAt(sequence, playhead);
    if (hit) prime(hit.index + 1);
  }

  for (const player of players) {
    player.setVisible(false);
    player.setVolume(0, true);
    player.onFrame((info) => onFrame(player, info));
  }

  return {
    on,
    setSequence,
    play,
    pause,
    toggle,
    seek,
    step,
    shuttle,
    preview,
    previewMedia,
    endPreview,
    sourcesChanged,
    get playhead() {
      return playhead;
    },
    get playing() {
      return speed !== 0;
    },
    get speed() {
      return speed;
    },
    get duration() {
      return total;
    },
    get previewing() {
      return previewFrame !== null || previewSource !== null;
    },
    get previewFrame() {
      return previewFrame;
    },
    /** For tests: which player is showing the picture. */
    get activePlayer() {
      return active();
    },
    get standbyPlayer() {
      return standby();
    },
  };
}

/**
 * The real player over a <video> element. `rate` is read through a getter
 * so a sequence-rate change needs no new players. `audio` is an optional
 * shared {context} used to apply gain above 0 dB, which `<video>.volume`
 * cannot express.
 */
export function createVideoPlayer(video, { getRate, audio = null, clock = defaultClock } = {}) {
  let url = null;
  let frameCallback = () => {};
  let gainNode = null;
  let volume = { linear: 1, muted: true };
  let rafId = null;
  let vfcId = null;
  let lastFallbackFrame = -1;
  const hasVfc = typeof video.requestVideoFrameCallback === 'function';

  video.preload = 'auto';
  video.playsInline = true;
  video.disablePictureInPicture = true;
  video.controls = false;
  video.muted = true;

  const fpsNow = () => {
    const r = getRate();
    return r.num / r.den;
  };

  function waitFor(event) {
    return new Promise((resolve, reject) => {
      const done = () => {
        video.removeEventListener(event, done);
        video.removeEventListener('error', fail);
        resolve();
      };
      const fail = () => {
        video.removeEventListener(event, done);
        video.removeEventListener('error', fail);
        reject(new Error('media error'));
      };
      video.addEventListener(event, done);
      video.addEventListener('error', fail);
    });
  }

  async function ready() {
    if (video.readyState >= 1) return;
    await waitFor('loadedmetadata');
  }

  async function seekTo(time) {
    await ready();
    const max = Number.isFinite(video.duration) ? Math.max(0, video.duration - 0.0005) : time;
    const target = Math.min(Math.max(0, time), max);
    if (Math.abs(video.currentTime - target) < 1e-6 && !video.seeking && video.readyState >= 2) return;
    const seeked = waitFor('seeked');
    video.currentTime = target;
    await seeked;
    if (video.readyState < 2) await waitFor('loadeddata');
  }

  function applyVolume() {
    if (audio && !gainNode && volume.linear > 1) {
      try {
        const context = audio.context();
        if (context) {
          const source = context.createMediaElementSource(video);
          gainNode = context.createGain();
          source.connect(gainNode).connect(context.destination);
        }
      } catch {
        gainNode = null;
      }
    }
    video.muted = volume.muted;
    if (gainNode) {
      video.volume = 1;
      gainNode.gain.value = volume.linear;
    } else {
      video.volume = Math.min(1, Math.max(0, volume.linear));
    }
  }

  function watchFrames() {
    if (hasVfc) {
      const handler = (now, metadata) => {
        vfcId = null;
        if (video.paused) return;
        const r = getRate();
        frameCallback({
          frame: Math.round((metadata.mediaTime * r.num) / r.den),
          displayTime: metadata.expectedDisplayTime ?? now,
        });
        if (!video.paused) vfcId = video.requestVideoFrameCallback(handler);
      };
      if (vfcId === null) vfcId = video.requestVideoFrameCallback(handler);
      return;
    }
    // Fallback: sample currentTime every animation frame. The frame on screen
    // is the one the position falls inside; its start time is estimated.
    const tick = () => {
      rafId = null;
      if (video.paused) return;
      const position = video.currentTime * fpsNow();
      const frame = Math.floor(position + 1e-6);
      if (frame !== lastFallbackFrame) {
        lastFallbackFrame = frame;
        const intoFrameMs = ((position - frame) * 1000) / fpsNow() / (video.playbackRate || 1);
        frameCallback({ frame, displayTime: clock.now() - intoFrameMs });
      }
      rafId = requestAnimationFrame(tick);
    };
    if (rafId === null) rafId = requestAnimationFrame(tick);
  }

  return {
    get url() {
      return url;
    },
    get element() {
      return video;
    },
    load(next) {
      if (next === url) return;
      url = next;
      lastFallbackFrame = -1;
      if (next) {
        video.src = next;
        video.load();
      } else {
        video.removeAttribute('src');
        video.load();
      }
    },
    seek(frame) {
      const r = getRate();
      return seekTo(((frame + 0.5) * r.den) / r.num);
    },
    cue(frame) {
      const r = getRate();
      return seekTo(((frame + 0.1) * r.den) / r.num);
    },
    async play() {
      lastFallbackFrame = -1;
      if (audio && audio.resume) audio.resume();
      await video.play();
      watchFrames();
    },
    pause() {
      if (!video.paused) video.pause();
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    },
    setRate(rate) {
      video.playbackRate = rate;
    },
    setVolume(linear, muted) {
      volume = { linear, muted };
      applyVolume();
    },
    setVisible(visible) {
      video.classList.toggle('is-visible', visible);
      video.setAttribute('aria-hidden', visible ? 'false' : 'true');
    },
    onFrame(cb) {
      frameCallback = cb;
    },
  };
}
