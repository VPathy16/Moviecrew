// AI edit layers, as data: clips in `video` lanes that cover a span of the
// shot under them. Pure functions, no DOM, so they are tested in Node.
//
// Lane order is stacking order: the first video lane is the lowest, the last
// is on top, and at any frame the top visible layer is what the film shows
// (the export composites them the same way, see film_workflow.clip_overlays).

import { layout, framesToSeconds } from './model.js';

export const LAYER_KIND = 'video';
/** Dissolve at each edge of a new layer, in frames (a quarter second at 24 fps). */
export const DEFAULT_DISSOLVE = 6;

/** Every clip in a video lane with where it sits: bottom lane first. */
export function placedLayers(sequence) {
  if (!sequence) return [];
  const starts = new Map(layout(sequence).map((item) => [item.id, item.start]));
  const result = [];
  (sequence.lanes || []).forEach((lane, laneIndex) => {
    if (lane.kind !== LAYER_KIND) return;
    for (const clip of lane.clips) {
      const start = (clip.anchor_id ? starts.get(clip.anchor_id) ?? 0 : 0) + clip.offset;
      result.push({ clip, lane, laneIndex, start, length: clip.source_out - clip.source_in });
    }
  });
  return result;
}

export function videoLanes(sequence) {
  return (sequence?.lanes || []).filter((lane) => lane.kind === LAYER_KIND);
}

/** How opaque a layer is at a timeline frame (0 outside it), following its dissolves. */
export function layerOpacity(entry, frame) {
  const into = frame - entry.start;
  if (into < 0 || into >= entry.length) return 0;
  let alpha = 1;
  const { fade_in: fadeIn = 0, fade_out: fadeOut = 0 } = entry.clip;
  if (fadeIn) alpha = Math.min(alpha, into / fadeIn);
  if (fadeOut) alpha = Math.min(alpha, (entry.length - into) / fadeOut);
  return Math.max(0, Math.min(1, alpha));
}

/** The top visible layer covering `frame`, or null. */
export function topLayerAt(sequence, frame) {
  const covering = placedLayers(sequence).filter((entry) => !entry.clip.mute && frame >= entry.start && frame < entry.start + entry.length);
  return covering.length ? covering[covering.length - 1] : null;
}

/**
 * The primary clip a range sits in, and the range clamped to it. A layer
 * belongs to one shot: it is made from that shot's take, so a range that
 * starts in one shot ends where that shot ends.
 */
export function rangeInShot(sequence, from, to) {
  const a = Math.min(from, to);
  const b = Math.max(from, to);
  const shot = layout(sequence).find((item) => a >= item.start && a < item.end);
  if (!shot) return null;
  const start = a;
  const end = Math.min(Math.max(b, a + 1), shot.end);
  return { shot, start, end, length: end - start };
}

/** The range of the shot's take, in source frames and in seconds, that a timeline range covers. */
export function sourceRange(range, rate) {
  const sourceIn = range.shot.take.source_in + (range.start - range.shot.start);
  const sourceOut = sourceIn + range.length;
  return { mediaId: range.shot.take.media_id, sourceIn, sourceOut, startS: framesToSeconds(sourceIn, rate), endS: framesToSeconds(sourceOut, rate) };
}

/** The lowest video lane with room for [start, start + length), or null when every lane is busy there. */
export function laneWithRoom(sequence, start, length) {
  const placed = placedLayers(sequence);
  for (const lane of videoLanes(sequence)) {
    const busy = placed.some((entry) => entry.lane.id === lane.id && entry.start < start + length && start < entry.start + entry.length);
    if (!busy) return lane;
  }
  return null;
}

/**
 * Commands that put a finished layer over its range: a new lane on top if
 * none has room, then the clip anchored to the shot under it, so it moves
 * when the cut changes. `frames` is how long the result is; a layer never
 * covers more than the range it was made for.
 */
export function placeLayerCommands(sequence, { range, mediaId, frames, laneId, clipId, dissolve = DEFAULT_DISSOLVE }) {
  const length = Math.max(1, Math.min(frames, range.length));
  const shot = layout(sequence).find((item) => item.id === range.shot.id);
  if (!shot) return null;
  const start = shot.start + (range.start - range.shot.start);
  const commands = [];
  let lane = laneWithRoom(sequence, start, length);
  if (!lane) {
    lane = { id: laneId, kind: LAYER_KIND, name: `AI ${videoLanes(sequence).length + 1}`, clips: [] };
    commands.push({ op: 'add_lane', lane });
  }
  const fade = Math.min(dissolve, Math.floor(length / 2));
  commands.push({
    op: 'add_lane_clip',
    lane_id: lane.id,
    clip: { id: clipId, media_id: mediaId, source_in: 0, source_out: length, anchor_id: shot.id, offset: start - shot.start, gain_db: 0, fade_in: fade, fade_out: fade, mute: false },
  });
  return commands;
}

/** Commands removing the layers anchored to a shot, so deleting a shot takes its edits with it. */
export function layersOfShotCommands(sequence, shotId) {
  return placedLayers(sequence).filter((entry) => entry.clip.anchor_id === shotId).map((entry) => ({ op: 'remove_lane_clip', lane_clip_id: entry.clip.id }));
}

/** Dollars, for a price line. */
export function priceFor(model, seconds) {
  if (!model || !model.paid) return 0;
  return Math.max(model.usd_per_second * seconds, model.usd_minimum || 0);
}
