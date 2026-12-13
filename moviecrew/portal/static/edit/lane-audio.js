// Plays the sound in lanes alongside the picture. The transport owns the
// picture and the playhead; this follows it: while the film plays forwards,
// every unmuted lane clip under the playhead plays from the matching source
// time, at the transport's speed, with its gain and fades applied. Paused,
// skimming or playing backwards, lanes are silent.
//
// One <audio> element per lane clip, created on first use. They are
// re-seeked only when they drift more than DRIFT_S from where the playhead
// says they should be, so normal playback is not interrupted by seeks.

import { fps, gainToLinear } from './model.js';
import { fadeGain, laneLayout } from './lanes.js';

const DRIFT_S = 0.12;
const PRELOAD_S = 2; // cue a clip this many seconds before it starts

export function createLaneAudio({ transport, media, getSequence, createElement = () => new Audio() }) {
  const players = new Map(); // lane clip id -> {element, mediaId}

  function player(clip) {
    let entry = players.get(clip.id);
    if (entry && entry.mediaId !== clip.media_id) {
      entry.element.pause();
      entry = null;
    }
    if (!entry) {
      const element = createElement();
      element.preload = 'auto';
      element.src = media.fileUrl(clip.media_id);
      entry = { element, mediaId: clip.media_id, cued: null };
      players.set(clip.id, entry);
    }
    return entry;
  }

  function stopAll() {
    for (const entry of players.values()) if (!entry.element.paused) entry.element.pause();
  }

  function sync() {
    const sequence = getSequence();
    if (!sequence) return;
    const speed = transport.speed;
    const frame = transport.playhead;
    const rate = fps(sequence.rate);
    const live = new Set();
    for (const row of laneLayout(sequence)) {
      for (const item of row.items) {
        const { clip } = item;
        live.add(clip.id);
        const inside = frame >= item.start && frame < item.end;
        const soon = !inside && item.start > frame && item.start - frame <= PRELOAD_S * rate;
        if (speed <= 0 || clip.mute || !(inside || soon)) {
          const entry = players.get(clip.id);
          if (entry && !entry.element.paused) entry.element.pause();
          continue;
        }
        const entry = player(clip);
        const element = entry.element;
        if (soon) {
          // Park at the in-point so the start is instant.
          const cue = clip.source_in / rate;
          if (entry.cued !== cue && element.paused) {
            entry.cued = cue;
            try {
              element.currentTime = cue;
            } catch {
              // Not seekable yet; the play branch seeks when it starts.
            }
          }
          continue;
        }
        const wanted = (clip.source_in + (frame - item.start)) / rate;
        element.volume = Math.min(1, gainToLinear(clip.gain_db || 0) * fadeGain(clip, frame - item.start));
        element.playbackRate = speed;
        if (element.paused) {
          entry.cued = null;
          try {
            element.currentTime = wanted;
          } catch {
            // ignore: metadata not loaded yet
          }
          const started = element.play();
          if (started && started.catch) started.catch(() => {});
        } else if (Math.abs(element.currentTime - wanted) > DRIFT_S * Math.max(1, speed)) {
          element.currentTime = wanted;
        }
      }
    }
    for (const [id, entry] of players) {
      if (!live.has(id)) {
        entry.element.pause();
        entry.element.removeAttribute('src');
        players.delete(id);
      }
    }
  }

  transport.on('playhead', () => {
    if (transport.playing) sync();
  });
  transport.on('state', (state) => {
    if (!state.playing || state.speed < 0) stopAll();
    else sync();
  });

  return {
    sync,
    stop: stopAll,
    /** For tests and the status line: lane clips that are sounding now. */
    get sounding() {
      return [...players].filter(([, entry]) => !entry.element.paused).map(([id]) => id);
    },
  };
}
