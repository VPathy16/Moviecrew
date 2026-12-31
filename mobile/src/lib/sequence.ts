import type { Clip, Sequence } from '../api/schema.ts';

import { SPEED, VOLUME_MAX } from './edits.ts';
import { TRANSITION_SECONDS, type Music, type Title } from './layers.ts';
import { clipFrames, clipStarts, locate } from './timeline.ts';

/**
 * Timeline edits, run on the phone. The same commands and rules as the
 * studio's moviecrew/sequence.py, for the primary storyline the app edits:
 * a gapless row of clips, time in whole frames at a rational rate. Pure, so
 * every rule is tested in node (sequence.test.ts). A command that breaks a
 * rule throws an EditError whose message is fit to show.
 */

export class EditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EditError';
  }
}

export type Command =
  | { op: 'insert_clip'; clip: Clip; index: number }
  | { op: 'remove_clip'; clip_id: string }
  | { op: 'move_clip'; clip_id: string; index: number }
  | { op: 'trim_clip'; clip_id: string; source_in: number; source_out: number }
  /** `at` is a frame of the clip's own video; the second half gets `new_id`. */
  | { op: 'split_clip'; clip_id: string; at: number; new_id: string }
  /** `whole` keeps all of the new video instead of the clip's trim, for one made from the trimmed part alone. */
  | { op: 'add_take'; clip_id: string; media_id: string; whole?: boolean }
  | { op: 'set_take'; clip_id: string; active: number }
  /** Changes how a clip looks, sounds or runs. An undefined value goes back to the clip as filmed. */
  | { op: 'edit_clip'; clip_id: string; patch: ClipEdit }
  /** Adds a title, or changes the one with its id. */
  | { op: 'put_title'; title: Title }
  | { op: 'remove_title'; title_id: string }
  | { op: 'set_music'; music: Music | null }
  | { op: 'set_canvas'; aspect_ratio: string; fit: string; resolution: string };

export type ClipEdit = Partial<Pick<Clip, 'framing' | 'colour' | 'speed' | 'mute' | 'gain_db' | 'transition'>>;

type Take = Clip['takes'][number];

/** Media lengths in frames, so a trim never reaches past the end of a video. */
export type MediaFrames = Readonly<Record<string, number | undefined>>;

export const RATE = { num: 24, den: 1 } as const;
export const RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'] as const;
export const RESOLUTIONS = ['480p', '720p', '1080p'] as const;

/** The timeline size for a shot's resolution: anything sharper than 1080p edits on a 1080p canvas. */
export function canvasResolution(resolution: string) {
  if ((RESOLUTIONS as readonly string[]).includes(resolution)) return resolution;
  const lines = /4k/i.test(resolution) ? 2160 : Number.parseInt(resolution, 10);
  return Number.isFinite(lines) && lines < 720 ? '480p' : '1080p';
}

export function emptySequence(aspect_ratio = '16:9', resolution = '720p'): Sequence {
  return { version: 2, rate: { ...RATE }, canvas: { aspect_ratio, fit: 'cover', resolution }, primary: [], lanes: [] };
}

export function newClip(id: string, media_id: string, source_in: number, source_out: number, story_shot = ''): Clip {
  return { id, takes: [{ media_id, source_in, source_out }], active: 0, mute: false, gain_db: 0, story_shot };
}

function indexOf(seq: Sequence, clipId: string) {
  const index = seq.primary.findIndex((c) => c.id === clipId);
  if (index < 0) throw new EditError('That clip is no longer on the timeline.');
  return index;
}

function checkClip(clip: Clip, media: MediaFrames) {
  for (const take of clip.takes) {
    if (!Number.isInteger(take.source_in) || !Number.isInteger(take.source_out)) throw new EditError('Clip times must be whole frames.');
    if (take.source_in < 0 || take.source_out <= take.source_in) throw new EditError('A clip needs at least one frame.');
    const length = media[take.media_id];
    if (length !== undefined && take.source_out > length) throw new EditError('That runs past the end of the video.');
  }
  const speed = clip.speed ?? 1;
  if (!(speed >= SPEED.min && speed <= SPEED.max)) throw new EditError(`A clip can run from ${SPEED.min} to ${SPEED.max} times its speed.`);
  const { transition } = clip;
  if (transition && !(transition.seconds >= TRANSITION_SECONDS.min && transition.seconds <= TRANSITION_SECONDS.max)) throw new EditError('That transition is too short or too long.');
  if (clip.active < 0 || clip.active >= clip.takes.length) throw new EditError('That take does not exist.');
}

/** Titles stay on the moment they were put on when the clips under them move, change length or go. */
function follow(before: Sequence, after: Sequence): Sequence {
  if (!before.titles?.length) return after;
  const { starts, total } = clipStarts(after.primary);
  const titles = before.titles.map((title) => {
    const under = locate(before.primary, title.start);
    if (!under) return title;
    const at = after.primary.findIndex((c) => c.id === under.clip.id);
    if (at < 0) return { ...title, start: Math.max(0, Math.min(title.start - under.offset, total - 1)) };
    return { ...title, start: starts[at]! + Math.min(under.offset, clipFrames(after.primary[at]!) - 1) };
  });
  return { ...after, titles };
}

export function apply(seq: Sequence, command: Command, media: MediaFrames = {}): Sequence {
  const next = change(seq, command, media);
  // Splitting moves nothing, and the later half has a new id.
  return next.primary === seq.primary || command.op === 'split_clip' ? next : follow(seq, next);
}

function change(seq: Sequence, command: Command, media: MediaFrames): Sequence {
  const primary = [...seq.primary];
  const titles = seq.titles ?? [];
  switch (command.op) {
    case 'insert_clip': {
      if (primary.some((c) => c.id === command.clip.id)) throw new EditError('That clip is already on the timeline.');
      checkClip(command.clip, media);
      const at = Math.max(0, Math.min(primary.length, command.index));
      primary.splice(at, 0, command.clip);
      return { ...seq, primary };
    }
    case 'remove_clip': {
      primary.splice(indexOf(seq, command.clip_id), 1);
      return { ...seq, primary };
    }
    case 'move_clip': {
      const from = indexOf(seq, command.clip_id);
      const to = Math.max(0, Math.min(primary.length - 1, command.index));
      const [clip] = primary.splice(from, 1);
      primary.splice(to, 0, clip!);
      return { ...seq, primary };
    }
    case 'trim_clip': {
      const index = indexOf(seq, command.clip_id);
      const clip = primary[index]!;
      const takes = clip.takes.map((t, i) => (i === clip.active ? { ...t, source_in: command.source_in, source_out: command.source_out } : t));
      const next = { ...clip, takes };
      checkClip(next, media);
      primary[index] = next;
      return { ...seq, primary };
    }
    case 'split_clip': {
      const index = indexOf(seq, command.clip_id);
      const clip = primary[index]!;
      const now = clip.takes[clip.active]!;
      if (command.at <= now.source_in || command.at >= now.source_out) throw new EditError('Move the playhead inside the clip to split it.');
      // Takes that don't reach the cut can't be in both halves.
      const takes = clip.takes.filter((t) => t.source_in < command.at && command.at < t.source_out);
      const half = (id: string, cut: (t: Take) => Take) => ({ ...clip, id, active: takes.indexOf(now), takes: takes.map(cut) });
      const halves = [half(clip.id, (t) => ({ ...t, source_out: command.at })), { ...half(command.new_id, (t) => ({ ...t, source_in: command.at })), transition: undefined }];
      halves.forEach((c) => checkClip(c, media));
      primary.splice(index, 1, ...halves);
      return { ...seq, primary };
    }
    case 'add_take': {
      const index = indexOf(seq, command.clip_id);
      const clip = primary[index]!;
      const now = clip.takes[clip.active]!;
      const length = media[command.media_id] ?? now.source_out;
      // The new version covers the same video, so it keeps the trim; a slightly shorter one ends sooner.
      const source_out = command.whole ? length : Math.min(now.source_out, length);
      const take = { media_id: command.media_id, source_in: command.whole ? 0 : Math.min(now.source_in, source_out - 1), source_out };
      const next = { ...clip, takes: [...clip.takes, take], active: clip.takes.length };
      checkClip(next, media);
      primary[index] = next;
      return { ...seq, primary };
    }
    case 'set_take': {
      const index = indexOf(seq, command.clip_id);
      const next = { ...primary[index]!, active: command.active };
      checkClip(next, media);
      primary[index] = next;
      return { ...seq, primary };
    }
    case 'edit_clip': {
      const index = indexOf(seq, command.clip_id);
      const next = { ...primary[index]!, ...command.patch };
      checkClip(next, media);
      primary[index] = next;
      return { ...seq, primary };
    }
    case 'put_title': {
      const { title } = command;
      if (!title.text.trim()) throw new EditError('Write something first.');
      if (!Number.isInteger(title.start) || !Number.isInteger(title.frames) || title.start < 0 || title.frames < 1) throw new EditError('A title needs whole frames.');
      const there = titles.some((t) => t.id === title.id);
      return { ...seq, titles: there ? titles.map((t) => (t.id === title.id ? title : t)) : [...titles, title] };
    }
    case 'remove_title':
      return { ...seq, titles: titles.filter((t) => t.id !== command.title_id) };
    case 'set_music': {
      const { music } = command;
      if (music && !(music.start >= 0 && music.start < music.seconds)) throw new EditError('That is past the end of the song.');
      if (music && !(music.volume >= 0 && music.volume <= VOLUME_MAX)) throw new EditError('Music can’t be that loud.');
      return { ...seq, music: music ?? undefined };
    }
    case 'set_canvas': {
      if (!(RATIOS as readonly string[]).includes(command.aspect_ratio)) throw new EditError(`${command.aspect_ratio} is not a supported shape.`);
      if (!(RESOLUTIONS as readonly string[]).includes(command.resolution)) throw new EditError(`${command.resolution} is not a supported size.`);
      if (command.fit !== 'cover' && command.fit !== 'contain') throw new EditError('Fit must be cover or contain.');
      return { ...seq, canvas: { aspect_ratio: command.aspect_ratio, fit: command.fit, resolution: command.resolution } };
    }
  }
}

export function applyAll(seq: Sequence, commands: readonly Command[], media: MediaFrames = {}): Sequence {
  return commands.reduce((s, c) => apply(s, c, media), seq);
}

/** `take` makes the video a new version of a clip already there. It keeps that clip's trim unless `whole`: a shot made again has its own length, and one made from the trimmed part alone has nothing to trim. */
export type Placement = { mode: 'append' | 'after' | 'before' | 'take'; clip_id: string; whole?: boolean };

/**
 * Versions up to 1.11.0 cut a shot made again to the length of the one it
 * replaced. This finds those takes among `remade` (their media) and gives
 * them back whole. A take the person has trimmed or split since stays as it is.
 */
export function wholeRemakes(seq: Sequence, remade: ReadonlySet<string>, media: MediaFrames): Sequence {
  const uses = new Map<string, number>();
  for (const { takes } of seq.primary) for (const { media_id } of takes) uses.set(media_id, (uses.get(media_id) ?? 0) + 1);
  let changed = false;
  const primary = seq.primary.map((clip) => {
    const takes = clip.takes.map((take, i) => {
      const length = media[take.media_id];
      if (!length || !remade.has(take.media_id) || uses.get(take.media_id) !== 1 || (take.source_in === 0 && take.source_out === length)) return take;
      const copied = clip.takes.slice(0, i).some((t) => take.source_out === Math.min(t.source_out, length) && take.source_in === Math.min(t.source_in, take.source_out - 1));
      if (!copied) return take;
      changed = true;
      return { ...take, source_in: 0, source_out: length };
    });
    return { ...clip, takes };
  });
  return changed ? follow(seq, { ...seq, primary }) : seq;
}

/**
 * Commands that put a finished video on the timeline. An extension shares
 * its joining frame with the clip it grew from, so that frame is dropped:
 * the head of an "after" video, the tail of a "before" one. A first clip
 * sets the canvas to the video's shape. A missing target appends.
 */
export function placementCommands(seq: Sequence, place: Placement, clip: Clip, canvas?: { aspect_ratio: string; resolution: string }): Command[] {
  const commands: Command[] = [];
  if (!seq.primary.length && canvas) {
    commands.push({ op: 'set_canvas', aspect_ratio: canvas.aspect_ratio, fit: 'cover', resolution: canvas.resolution });
  }
  const target = seq.primary.findIndex((c) => c.id === place.clip_id);
  const take = clip.takes[0]!;
  if (place.mode === 'take' && target >= 0) return [{ op: 'add_take', clip_id: place.clip_id, media_id: take.media_id, ...(place.whole ? { whole: true } : {}) }];
  const room = take.source_out - take.source_in > 1;
  if (place.mode === 'after' && target >= 0) {
    const placed = room ? { ...clip, takes: [{ ...take, source_in: take.source_in + 1 }] } : clip;
    commands.push({ op: 'insert_clip', clip: placed, index: target + 1 });
  } else if (place.mode === 'before' && target >= 0) {
    const placed = room ? { ...clip, takes: [{ ...take, source_out: take.source_out - 1 }] } : clip;
    commands.push({ op: 'insert_clip', clip: placed, index: target });
  } else {
    commands.push({ op: 'insert_clip', clip, index: seq.primary.length });
  }
  return commands;
}
