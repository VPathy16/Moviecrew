// Read-only derivations for the lanes under the primary storyline: where
// each connected clip sits, which clip a drop would connect to, whether a
// lane has room, snapping, and the commands a lane edit sends. Like
// model.js, nothing here edits a film; the server decides.
//
// A lane clip's timeline start is its anchor's start plus its offset (the
// sequence start when it has no anchor), exactly as `_absolute_start` in
// sequence.py computes it.

import { clipStarts, duration, layout } from './model.js';

export const AUDIO_LANE_KINDS = ['music', 'dialogue', 'effects'];

export const LANE_KIND_NAMES = { music: 'Music', dialogue: 'Dialogue', effects: 'Effects', video: 'Video' };

/** Timeline frame where each primary clip starts, by clip id. */
export function anchorStarts(sequence) {
  const starts = clipStarts(sequence);
  const byId = new Map();
  sequence.primary.forEach((clip, index) => byId.set(clip.id, starts[index]));
  return byId;
}

export function laneClipLength(clip) {
  return clip.source_out - clip.source_in;
}

/** Absolute start of a lane clip, given `anchorStarts(sequence)`. */
export function laneClipStart(starts, clip) {
  const base = clip.anchor_id == null ? 0 : starts.get(clip.anchor_id) ?? 0;
  return base + clip.offset;
}

/**
 * Every lane with its clips placed: `[{lane, index, items: [{clip, laneId,
 * start, length, end}]}]`, items sorted by start. `overrides` maps a lane
 * clip id to `{start?, source_in?, source_out?, laneId?}`, a drag preview.
 * A clip whose override names another lane is drawn in that lane.
 */
export function laneLayout(sequence, overrides = {}) {
  const starts = anchorStarts(sequence);
  const rows = sequence.lanes.map((lane, index) => ({ lane, index, items: [] }));
  const byId = new Map(rows.map((row) => [row.lane.id, row]));
  for (const lane of sequence.lanes) {
    for (const clip of lane.clips) {
      const change = overrides[clip.id] || {};
      const range = { source_in: change.source_in ?? clip.source_in, source_out: change.source_out ?? clip.source_out };
      const start = change.start ?? laneClipStart(starts, clip);
      const length = range.source_out - range.source_in;
      const row = byId.get(change.laneId) || byId.get(lane.id);
      row.items.push({ clip: { ...clip, ...range }, laneId: row.lane.id, start, length, end: start + length });
    }
  }
  for (const row of rows) row.items.sort((a, b) => a.start - b.start);
  return rows;
}

/** Find a lane clip: `{lane, laneIndex, clip}` or null. */
export function findLaneClip(sequence, id) {
  for (let laneIndex = 0; laneIndex < sequence.lanes.length; laneIndex++) {
    const lane = sequence.lanes[laneIndex];
    const clip = lane.clips.find((c) => c.id === id);
    if (clip) return { lane, laneIndex, clip };
  }
  return null;
}

export function isLaneClip(sequence, id) {
  return Boolean(sequence && id && findLaneClip(sequence, id));
}

/**
 * What a lane clip starting at timeline frame `start` connects to: the
 * primary clip under that frame (the last clip when past the end), with the
 * offset from that clip's start. With an empty storyline it is anchored to
 * the sequence start.
 */
export function anchorFor(sequence, start) {
  const items = layout(sequence);
  if (!items.length) return { anchor_id: null, offset: start };
  let hit = items[items.length - 1];
  for (const item of items) {
    if (start < item.end) {
      hit = item;
      break;
    }
  }
  if (start < 0) hit = items[0];
  return { anchor_id: hit.id, offset: start - hit.start };
}

/** True when [start, start+length) is free in lane `laneId`, ignoring clip `ignoreId`. */
export function fitsInLane(sequence, laneId, start, length, ignoreId = null) {
  if (start < 0 || length < 1) return false;
  const row = laneLayout(sequence).find((r) => r.lane.id === laneId);
  if (!row) return false;
  return row.items.every((item) => item.clip.id === ignoreId || item.end <= start || item.start >= start + length);
}

/** The first audio lane (of `kind` when given) with room for the range, or null. */
export function freeLane(sequence, start, length, kind = null) {
  for (const lane of sequence.lanes) {
    if (!AUDIO_LANE_KINDS.includes(lane.kind)) continue;
    if (kind && lane.kind !== kind) continue;
    if (fitsInLane(sequence, lane.id, start, length)) return lane.id;
  }
  return null;
}

/** A unique, readable name for a new lane of `kind`: "Music", "Music 2", ... */
export function nextLaneName(sequence, kind) {
  const base = LANE_KIND_NAMES[kind] || 'Lane';
  const names = new Set(sequence.lanes.map((lane) => lane.name));
  if (!names.has(base)) return base;
  for (let n = 2; ; n++) if (!names.has(`${base} ${n}`)) return `${base} ${n}`;
}

export function newLane(id, kind, name) {
  return { id, kind, name, clips: [] };
}

export function newLaneClip(id, mediaId, frames, anchor) {
  return { id, media_id: mediaId, source_in: 0, source_out: frames, anchor_id: anchor.anchor_id, offset: anchor.offset, gain_db: 0, fade_in: 0, fade_out: 0, mute: false };
}

/**
 * Commands that connect `mediaId` (`frames` long) at timeline frame `start`.
 * Uses `laneId` when given and free, else the first free audio lane, else
 * adds a new lane of `kind` first. `makeId` supplies fresh ids.
 */
export function connectCommands(sequence, { mediaId, frames, start, laneId = null, kind = 'music', makeId }) {
  const anchor = anchorFor(sequence, start);
  const clip = newLaneClip(makeId(), mediaId, frames, anchor);
  const commands = [];
  let target = laneId && fitsInLane(sequence, laneId, start, frames) ? laneId : null;
  if (!target) target = freeLane(sequence, start, frames, laneId ? null : kind) || freeLane(sequence, start, frames);
  if (!target) {
    target = makeId();
    commands.push({ op: 'add_lane', lane: newLane(target, kind, nextLaneName(sequence, kind)) });
  }
  commands.push({ op: 'add_lane_clip', lane_id: target, clip });
  return { commands, clipId: clip.id, laneId: target };
}

/**
 * The range and start a trim drag proposes for a lane clip. A head trim
 * moves the start with it, so the sound under the rest of the clip stays
 * where it was. Keeps at least one frame, stays inside the source and
 * never starts before frame 0.
 */
export function laneTrim(clip, start, edge, delta, sourceFrames) {
  const limit = Number.isFinite(sourceFrames) && sourceFrames > 0 ? sourceFrames : Infinity;
  if (edge === 'in') {
    const lowest = Math.max(-clip.source_in, -start);
    const d = Math.min(Math.max(delta, lowest), clip.source_out - clip.source_in - 1);
    return { source_in: clip.source_in + d, source_out: clip.source_out, start: start + d };
  }
  const sourceOut = Math.max(Math.min(limit, clip.source_out + delta), clip.source_in + 1);
  return { source_in: clip.source_in, source_out: sourceOut, start };
}

/**
 * Commands that put lane clip `id` at `start` in lane `laneId` with the
 * given source range, re-connecting it to the primary clip under its new
 * start. One remove and one add, so the change is a single revision and
 * no intermediate state can collide. Fades shrink to fit a shorter clip.
 * Returns null when nothing would change.
 */
export function placeLaneClipCommands(sequence, id, { start, laneId, source_in, source_out }) {
  const found = findLaneClip(sequence, id);
  if (!found) return null;
  const { clip, lane } = found;
  const range = { source_in: source_in ?? clip.source_in, source_out: source_out ?? clip.source_out };
  const target = laneId || lane.id;
  const currentStart = laneClipStart(anchorStarts(sequence), clip);
  if (start === currentStart && target === lane.id && range.source_in === clip.source_in && range.source_out === clip.source_out) return null;
  const anchor = anchorFor(sequence, start);
  const length = range.source_out - range.source_in;
  let fadeIn = Math.min(clip.fade_in, length);
  let fadeOut = Math.min(clip.fade_out, length - fadeIn);
  const next = { ...clip, ...range, anchor_id: anchor.anchor_id, offset: anchor.offset, fade_in: fadeIn, fade_out: fadeOut };
  return [
    { op: 'remove_lane_clip', lane_clip_id: id },
    { op: 'add_lane_clip', lane_id: target, clip: next },
  ];
}

/** Frames a drag can snap to: cuts, the film's end, the playhead and lane clip edges. */
export function snapPoints(sequence, { playhead = null, exclude = null } = {}) {
  const points = new Set(clipStarts(sequence));
  points.add(duration(sequence));
  if (playhead !== null) points.add(playhead);
  for (const row of laneLayout(sequence)) {
    for (const item of row.items) {
      if (item.clip.id === exclude) continue;
      points.add(item.start);
      points.add(item.end);
    }
  }
  return [...points].sort((a, b) => a - b);
}

/** `frame` moved to the nearest point within `tolerance` frames, if any. */
export function snap(frame, points, tolerance) {
  let best = frame;
  let distance = tolerance + 1;
  for (const point of points) {
    const d = Math.abs(point - frame);
    if (d <= tolerance && d < distance) {
      best = point;
      distance = d;
    }
  }
  return best;
}

/**
 * Snap a clip being moved: whichever of its start or end lands nearest a
 * snap point wins. Returns the new start.
 */
export function snapMove(start, length, points, tolerance) {
  const head = snap(start, points, tolerance);
  const tail = snap(start + length, points, tolerance) - length;
  const headD = head === start ? Infinity : Math.abs(head - start);
  const tailD = tail === start ? Infinity : Math.abs(tail - start);
  if (headD === Infinity && tailD === Infinity) return start;
  return headD <= tailD ? head : tail;
}

/**
 * Linear fade gain (0..1) at `frame` frames into a lane clip: ramps up over
 * `fade_in`, down over `fade_out`, 1 in between. Outside the clip, 0.
 */
export function fadeGain(clip, frame) {
  const length = laneClipLength(clip);
  if (frame < 0 || frame >= length) return 0;
  let gain = 1;
  if (clip.fade_in > 0 && frame < clip.fade_in) gain = Math.min(gain, (frame + 0.5) / clip.fade_in);
  const fromEnd = length - frame;
  if (clip.fade_out > 0 && fromEnd <= clip.fade_out) gain = Math.min(gain, (fromEnd - 0.5) / clip.fade_out);
  return Math.max(0, Math.min(1, gain));
}

/** Every media id the lanes use. */
export function laneMediaIds(sequence) {
  const ids = new Set();
  for (const lane of sequence.lanes) for (const clip of lane.clips) ids.add(clip.media_id);
  return [...ids];
}
