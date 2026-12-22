// Read-only derivations of a sequence dict (the shape `Sequence.to_dict()`
// returns). Nothing here changes a film: every edit is a command sent to
// the server, and the page re-renders from the sequence the server returns.
// The functions that compute a command's parameters (where to insert, which
// index a dragged clip lands on, the range a trim drag proposes) only
// propose; the server decides.
//
// Time is integer frames at the sequence's rational rate `{num, den}`;
// seconds and pixels appear only at the edges. Ranges are half-open
// [source_in, source_out), like the server's.

// ---- rates and seconds ------------------------------------------------------

/** '24' or '30000/1001' -> {num, den}, reduced. Throws on anything else. */
export function parseRate(text) {
  const match = /^([0-9]{1,6})(?:\/([0-9]{1,6}))?$/.exec(String(text).trim());
  if (!match) throw new Error(`not a frame rate: ${text}`);
  const num = Number(match[1]);
  const den = Number(match[2] || 1);
  if (!num || !den) throw new Error(`not a frame rate: ${text}`);
  const divisor = gcd(num, den);
  return { num: num / divisor, den: den / divisor };
}

function gcd(a, b) {
  while (b) [a, b] = [b, a % b];
  return a;
}

/** The query-string form the proxy routes take: '24' or '30000/1001'. */
export function rateText(rate) {
  return rate.den === 1 ? String(rate.num) : `${rate.num}/${rate.den}`;
}

/** Frames per second as a float (for media clocks only; never for frame maths). */
export function fps(rate) {
  return rate.num / rate.den;
}

/** Milliseconds one frame lasts at normal speed. */
export function frameMs(rate) {
  return (1000 * rate.den) / rate.num;
}

export function framesToSeconds(frames, rate) {
  return (frames * rate.den) / rate.num;
}

/**
 * Seconds to the nearest frame, ties rounding up to the later frame, as
 * `FrameRate.to_frames` does on the server. The tiny epsilon absorbs float
 * error so that, for example, exactly 1/16 s at 24 fps (1.5 frames) is 2.
 */
export function secondsToFrames(seconds, rate) {
  return Math.floor((seconds * rate.num) / rate.den + 0.5 + 1e-9);
}

/**
 * Frames a source of `durationS` seconds has as a proxy at `rate`: the same
 * rule as `proxy.proxy_frame_count` (round half up, at least one frame).
 * Only an estimate until `proxy-info` reports the proxy's real frame count.
 */
export function proxyFrameCount(durationS, rate) {
  return Math.max(1, secondsToFrames(durationS, rate));
}

// ---- media time <-> frames ---------------------------------------------------

/**
 * The media time to seek to so a paused `<video>` shows source frame `n` of a
 * proxy: the middle of the frame, so neither rounding direction lands on a
 * neighbour. Frame n of a proxy is frame n of the sequence's frame grid.
 */
export function frameToMediaTime(frame, rate) {
  return ((frame + 0.5) * rate.den) / rate.num;
}

/**
 * Where to park a player that will start *playing* at frame `n`: just after
 * the frame begins, so frame n is shown for (almost) its full duration once
 * playback starts, rather than only the second half of it.
 */
export const CUE_PHASE = 0.1;
export function frameToCueTime(frame, rate) {
  return ((frame + CUE_PHASE) * rate.den) / rate.num;
}

/**
 * The frame a presentation timestamp belongs to. `requestVideoFrameCallback`
 * reports `mediaTime` as the presented frame's own timestamp (n/fps, give or
 * take float error), so this rounds to the nearest frame.
 */
export function presentedTimeToFrame(mediaTime, rate) {
  return Math.round((mediaTime * rate.num) / rate.den);
}

/**
 * The frame on screen at a playback position (`currentTime`), which lies
 * somewhere inside the frame: floor, with a small epsilon for float error.
 */
export function positionToFrame(currentTime, rate) {
  return Math.floor((currentTime * rate.num) / rate.den + 1e-6);
}

// ---- pixels -------------------------------------------------------------------

export function frameToPx(frame, pxPerFrame) {
  return frame * pxPerFrame;
}

/** The frame under pixel `px` (a frame occupies [f*ppf, (f+1)*ppf)). */
export function pxToFrame(px, pxPerFrame) {
  return Math.floor(px / pxPerFrame);
}

/** The frame boundary nearest pixel `px`: for edges and drag deltas. */
export function pxToBoundary(px, pxPerFrame) {
  return Math.round(px / pxPerFrame);
}

// ---- timecode -----------------------------------------------------------------

/**
 * The whole number of frames counted per timecode second: the rate rounded
 * to the nearest integer (24 for 24 and 24000/1001, 30 for 30000/1001).
 */
export function timecodeBase(rate) {
  return Math.max(1, Math.round(rate.num / rate.den));
}

/**
 * `HH:MM:SS:FF` for a frame count.
 *
 * Fractional rates use non-drop-frame timecode: frames are counted in
 * groups of `timecodeBase(rate)` (30 for 29.97) and no frame numbers are
 * skipped, so every frame has exactly one label and labels are contiguous.
 * The cost, as with any non-drop count at 29.97, is that the label runs
 * 0.1% behind the wall clock (about 3.6 s per hour). Drop-frame (`;`) is
 * not used; it only exists to hide that drift.
 */
export function formatTimecode(frame, rate) {
  const base = timecodeBase(rate);
  const sign = frame < 0 ? '-' : '';
  let rest = Math.abs(Math.trunc(frame));
  const ff = rest % base;
  rest = Math.floor(rest / base);
  const ss = rest % 60;
  rest = Math.floor(rest / 60);
  const mm = rest % 60;
  const hh = Math.floor(rest / 60);
  const two = (n) => String(n).padStart(2, '0');
  return `${sign}${two(hh)}:${two(mm)}:${two(ss)}:${two(ff)}`;
}

/** A short human duration: "4.5 s", "1 min 3.0 s". */
export function formatSeconds(seconds) {
  if (!Number.isFinite(seconds)) return '';
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} min ${(seconds - minutes * 60).toFixed(1)} s`;
}

// ---- the primary storyline ----------------------------------------------------

export function activeTake(clip) {
  return clip.takes[clip.active];
}

export function takeLength(take) {
  return take.source_out - take.source_in;
}

export function clipLength(clip) {
  return takeLength(activeTake(clip));
}

/** Timeline frame where each primary clip starts (the sum of lengths before it). */
export function clipStarts(sequence) {
  const starts = [];
  let position = 0;
  for (const clip of sequence.primary) {
    starts.push(position);
    position += clipLength(clip);
  }
  return starts;
}

/** Length of the film in frames: the end of the primary storyline. Lanes do not count. */
export function duration(sequence) {
  let total = 0;
  for (const clip of sequence.primary) total += clipLength(clip);
  return total;
}

/**
 * Position of every primary clip. `overrides` maps a clip id to a proposed
 * `{source_in, source_out}` for its active take (a trim being dragged), so
 * the timeline can preview the ripple without anything being edited.
 */
export function layout(sequence, overrides = {}) {
  const result = [];
  let position = 0;
  sequence.primary.forEach((clip, index) => {
    const take = overrides[clip.id] ? { ...activeTake(clip), ...overrides[clip.id] } : activeTake(clip);
    const length = takeLength(take);
    result.push({ id: clip.id, index, clip, take, start: position, length, end: position + length });
    position += length;
  });
  return result;
}

export function clipIndex(sequence, clipId) {
  return sequence.primary.findIndex((clip) => clip.id === clipId);
}

/**
 * The clip showing at timeline frame `frame` and the source frame it shows:
 * `{index, clip, start, sourceFrame}`, or null outside [0, duration).
 */
export function clipAt(sequence, frame) {
  if (!Number.isInteger(frame) || frame < 0) return null;
  let position = 0;
  for (let index = 0; index < sequence.primary.length; index++) {
    const clip = sequence.primary[index];
    const length = clipLength(clip);
    if (frame < position + length) {
      return { index, clip, start: position, sourceFrame: activeTake(clip).source_in + (frame - position) };
    }
    position += length;
  }
  return null;
}

/** The last frame the playhead can rest on: duration - 1, or 0 for an empty film. */
export function lastFrame(sequence) {
  return Math.max(0, duration(sequence) - 1);
}

export function clampFrame(sequence, frame) {
  return Math.min(Math.max(0, Math.round(frame)), lastFrame(sequence));
}

/**
 * Where the playhead can jump with previous/next cut: every clip start,
 * and the last frame of the film. Sorted, unique.
 */
export function cutPoints(sequence) {
  const points = new Set(clipStarts(sequence));
  points.add(lastFrame(sequence));
  return [...points].sort((a, b) => a - b);
}

export function previousCut(sequence, frame) {
  const before = cutPoints(sequence).filter((point) => point < frame);
  return before.length ? before[before.length - 1] : 0;
}

export function nextCut(sequence, frame) {
  const after = cutPoints(sequence).find((point) => point > frame);
  return after === undefined ? lastFrame(sequence) : after;
}

/**
 * The `split_clip` a blade at `frame` would send, or null when the frame is
 * not strictly inside a clip (on its first frame, or past the end).
 */
export function bladeTarget(sequence, frame) {
  const hit = clipAt(sequence, frame);
  if (!hit || frame === hit.start) return null;
  return { clip_id: hit.clip.id, frame };
}

/**
 * Where "insert at playhead" puts a new clip: `{index, split}`, where
 * `split` is the `split_clip` to send first when the playhead is inside a
 * clip (then the new clip goes between the halves), else null.
 */
export function insertionPoint(sequence, frame) {
  const hit = clipAt(sequence, frame);
  if (!hit) return { index: sequence.primary.length, split: null };
  if (frame === hit.start) return { index: hit.index, split: null };
  return { index: hit.index + 1, split: { clip_id: hit.clip.id, frame } };
}

/**
 * The storyline boundary nearest timeline frame `frame` for a clip being
 * dragged: 0 is before the first clip, n after the last. A boundary is
 * chosen by which side of each clip's middle the pointer is on.
 */
export function boundaryAt(sequence, frame) {
  let boundary = 0;
  for (const item of layout(sequence)) {
    if (frame >= item.start + item.length / 2) boundary = item.index + 1;
  }
  return boundary;
}

/** Timeline frame of boundary `k` (0..n). */
export function boundaryFrame(sequence, boundary) {
  const items = layout(sequence);
  if (boundary <= 0 || !items.length) return 0;
  if (boundary >= items.length) return items[items.length - 1].end;
  return items[boundary].start;
}

/**
 * The `move_clip` index for dropping clip `from` at boundary `boundary`
 * ("ends up at index in the resulting storyline"), or null when the drop
 * leaves it where it is.
 */
export function moveIndex(from, boundary) {
  const index = boundary > from ? boundary - 1 : boundary;
  return index === from ? null : index;
}

/**
 * The range a trim drag proposes for a take: `edge` is 'in' or 'out',
 * `delta` whole frames (positive = later). Clamped so the take keeps at
 * least one frame and stays inside [0, sourceFrames).
 */
export function trimRange(take, edge, delta, sourceFrames) {
  const limit = Number.isFinite(sourceFrames) && sourceFrames > 0 ? sourceFrames : Infinity;
  if (edge === 'in') {
    const sourceIn = Math.min(Math.max(0, take.source_in + delta), take.source_out - 1);
    return { source_in: sourceIn, source_out: take.source_out };
  }
  const sourceOut = Math.max(Math.min(limit, take.source_out + delta), take.source_in + 1);
  return { source_in: take.source_in, source_out: sourceOut };
}

/** Every media id the primary storyline uses, active take or not. Lanes are ignored. */
export function primaryMediaIds(sequence) {
  const ids = new Set();
  for (const clip of sequence.primary) for (const take of clip.takes) ids.add(take.media_id);
  return [...ids];
}

/** Linear amplitude for a gain in decibels. */
export function gainToLinear(db) {
  return Math.pow(10, db / 20);
}

/** The ratio width/height of a canvas aspect such as '16:9'. */
export function aspectValue(aspectRatio) {
  const [w, h] = String(aspectRatio).split(':').map(Number);
  return w > 0 && h > 0 ? w / h : 16 / 9;
}

/** A fresh clip dict with one take, ready for an `insert_clip` command. */
export function newClip(id, mediaId, frames) {
  return { id, takes: [{ media_id: mediaId, source_in: 0, source_out: frames }], active: 0, mute: false, gain_db: 0 };
}

/**
 * The frames each clip's transitions use, fitted to the clips: the same rule
 * as `transition_spans` on the server. `fade_in`/`fade_out` fade from/to
 * black at a clip's head/tail; `dissolve` is the head frames where the clip
 * before shows through. A dissolve on the first clip fades up from black.
 */
export function transitionSpans(sequence) {
  const primary = sequence.primary;
  const spans = primary.map(() => ({ fade_in: 0, fade_out: 0, dissolve: 0 }));
  primary.forEach((clip, index) => {
    const kind = clip.transition || 'cut';
    if (kind === 'cut') return;
    const frames = Math.min(clip.transition_frames || 0, takeLength(clip.takes[clip.active]));
    if (kind === 'dissolve' && index > 0) {
      spans[index].dissolve = frames;
    } else {
      spans[index].fade_in = frames;
      if (kind === 'fade' && index > 0) {
        const before = primary[index - 1];
        spans[index - 1].fade_out = Math.min(clip.transition_frames, takeLength(before.takes[before.active]));
      }
    }
  });
  return spans;
}

/** How dark the picture is at `frame` (0 clear, 1 black), for previewing fades. */
export function fadeLevel(sequence, frame) {
  const hit = clipAt(sequence, frame);
  if (!hit) return 0;
  const span = transitionSpans(sequence)[hit.index];
  const into = frame - hit.start;
  const left = hit.start + takeLength(hit.clip.takes[hit.clip.active]) - 1 - frame;
  let level = 0;
  if (span.fade_in && into < span.fade_in) level = Math.max(level, 1 - into / span.fade_in);
  if (span.fade_out && left < span.fade_out) level = Math.max(level, 1 - left / Math.max(1, span.fade_out - 1));
  return Math.min(1, Math.max(0, level));
}

/** The frames where named scenes begin, in order: [{frame, name, clipId}]. */
export function scenes(sequence) {
  return layout(sequence).filter((item) => item.clip.scene).map((item) => ({ frame: item.start, name: item.clip.scene, clipId: item.id }));
}
