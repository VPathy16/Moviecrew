import type { Clip, FilmItem, ProjectDetail, Sequence } from '../api/schema.ts';

/**
 * Timeline arithmetic, kept pure so it is tested without React
 * (timeline.test.ts). The server stores time as whole frames at the
 * sequence's rational rate; seconds exist only at the edges, as here.
 */

export type Rate = Sequence['rate'];

export const toSeconds = (frames: number, rate: Rate) => (frames * rate.den) / rate.num;
export const toFrames = (seconds: number, rate: Rate) => Math.round((seconds * rate.num) / rate.den);

export function activeTake(clip: Clip) {
  return clip.takes[clip.active] ?? clip.takes[0]!;
}

export function clipFrames(clip: Clip) {
  const take = activeTake(clip);
  return take.source_out - take.source_in;
}

/** Each clip's start frame on the timeline; the storyline is gapless. */
export function clipStarts(primary: readonly Clip[]) {
  const starts: number[] = [];
  let at = 0;
  for (const clip of primary) {
    starts.push(at);
    at += clipFrames(clip);
  }
  return { starts, total: at };
}

/** The clip under a timeline frame and the frame inside its media, or null past the end. */
export function locate(primary: readonly Clip[], frame: number) {
  let at = 0;
  for (let index = 0; index < primary.length; index++) {
    const clip = primary[index]!;
    const length = clipFrames(clip);
    if (frame < at + length) return { index, clip, offset: frame - at, mediaFrame: activeTake(clip).source_in + (frame - at) };
    at += length;
  }
  return null;
}

/** m:ss, or h:mm:ss past an hour. */
export function timecode(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${rest}` : `${m}:${rest}`;
}

/** What the extension endpoints call a clip: its media and trimmed range in seconds. */
export function span(clip: Clip, rate: Rate) {
  const take = activeTake(clip);
  return { video_id: take.media_id, start: toSeconds(take.source_in, rate), end: toSeconds(take.source_out, rate) };
}

/** Planned shots in screening order, each with the prompt the crew wrote for it. */
export function plannedShots(detail: ProjectDetail) {
  const shots = detail.project.scenes.flatMap((scene) => scene.shots);
  const plan = detail.project.render_plan;
  const byId = new Map(shots.map((shot) => [shot.id, shot]));
  const order = (plan?.order ?? []).filter((id) => byId.has(id));
  const ids = order.length ? order : shots.map((shot) => shot.id);
  const prompts = new Map((plan?.intents ?? []).map((intent) => [intent.shot_id, intent.description]));
  return ids.map((id) => ({ id, prompt: (prompts.get(id) || byId.get(id)?.description || '').trim() }));
}

const RUNNING = new Set(['queued', 'submitting', 'running', 'waiting', 'uncertain']);

export type Job = { item: FilmItem; state: 'running' | 'failed' };

/**
 * Generations the app asked the server to place that are not on the
 * timeline yet: still running, or failed and not yet dismissed.
 */
export function pendingJobs(items: readonly FilmItem[], dismissed: ReadonlySet<string>): Job[] {
  return items
    .filter((item) => item.kind === 'video' && item.place && !item.placed_clip_id && !dismissed.has(item.id))
    .flatMap((item): Job[] => {
      if (RUNNING.has(item.status)) return [{ item, state: 'running' }];
      if (item.status === 'failed' || item.place_error) return [{ item, state: 'failed' }];
      return [];
    })
    .sort((a, b) => (a.item.created ?? 0) - (b.item.created ?? 0));
}

/** Where a pending job will land: the index in the strip it shows at. */
export function jobIndex(job: Job, primary: readonly Clip[]) {
  const place = job.item.place;
  if (!place || place.mode === 'append') return primary.length;
  const at = primary.findIndex((clip) => clip.id === place.clip_id);
  if (at < 0) return primary.length;
  return place.mode === 'after' ? at + 1 : at;
}

/* ---- strip geometry ------------------------------------------------------ */

export type Segment =
  | { kind: 'clip'; clip: Clip; index: number; x: number; width: number; startFrame: number; frames: number }
  | { kind: 'job'; job: Job; x: number; width: number; atFrame: number };

/**
 * Lay clips and pending generations out along the strip. A pending job sits
 * where it will land and takes `jobWidth` pixels but no time, so the
 * playhead jumps across it.
 */
export function layoutStrip(primary: readonly Clip[], jobs: readonly Job[], pxPerFrame: number, jobWidth: number, gap = 0) {
  const segments: Segment[] = [];
  const byIndex = new Map<number, Job[]>();
  for (const job of jobs) {
    const at = jobIndex(job, primary);
    byIndex.set(at, [...(byIndex.get(at) ?? []), job]);
  }
  let x = 0;
  let frame = 0;
  for (let index = 0; index <= primary.length; index++) {
    for (const job of byIndex.get(index) ?? []) {
      segments.push({ kind: 'job', job, x, width: jobWidth, atFrame: frame });
      x += jobWidth + gap;
    }
    const clip = primary[index];
    if (!clip) break;
    const frames = clipFrames(clip);
    const width = frames * pxPerFrame;
    segments.push({ kind: 'clip', clip, index, x, width, startFrame: frame, frames });
    x += width + gap;
    frame += frames;
  }
  return { segments, width: Math.max(0, x - gap), total: frame };
}

export function frameAtX(segments: readonly Segment[], x: number, total: number) {
  for (const s of segments) {
    if (x < s.x + s.width) {
      if (s.kind === 'job') return s.atFrame;
      return Math.min(s.startFrame + s.frames - 1, s.startFrame + Math.max(0, Math.floor(((x - s.x) / s.width) * s.frames)));
    }
  }
  return total;
}

export function xAtFrame(segments: readonly Segment[], frame: number) {
  let last = 0;
  for (const s of segments) {
    if (s.kind !== 'clip') continue;
    if (frame < s.startFrame + s.frames) return s.x + ((frame - s.startFrame) / s.frames) * s.width;
    last = s.x + s.width;
  }
  return last;
}
