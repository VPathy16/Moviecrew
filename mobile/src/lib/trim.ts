/**
 * Trim-handle arithmetic, pure so it runs on the UI thread as a worklet
 * and in node tests (trim.test.ts). Positions are pixels across the
 * media's full filmstrip; ranges are whole media frames.
 */

export type Range = { start: number; end: number };

/** Move one handle, keeping it inside the track and `min` away from the other. */
export function dragHandle(range: Range, side: 'start' | 'end', to: number, track: number, min: number): Range {
  'worklet';
  if (side === 'start') return { start: Math.min(Math.max(0, to), range.end - min), end: range.end };
  return { start: range.start, end: Math.max(Math.min(track, to), range.start + min) };
}

/** Pixel range to whole frames of the media, never shorter than `minFrames`. */
export function toFrameRange(px: Range, track: number, frames: number, minFrames: number): Range {
  'worklet';
  if (track <= 0) return { start: 0, end: frames };
  const start = Math.max(0, Math.min(frames - minFrames, Math.round((px.start / track) * frames)));
  const end = Math.min(frames, Math.max(start + minFrames, Math.round((px.end / track) * frames)));
  return { start, end };
}

export function toPixelRange(range: Range, track: number, frames: number): Range {
  return frames > 0 ? { start: (range.start / frames) * track, end: (range.end / frames) * track } : { start: 0, end: track };
}
