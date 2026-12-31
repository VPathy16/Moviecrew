import type { Clip, Sequence } from '../api/schema.ts';

import { clipFrames, clipStarts, toSeconds } from './timeline.ts';

/**
 * What lies over the clips: titles, and the pictures that carry one clip
 * into the next. Where each is at any moment is worked out here, for the
 * preview and the saved film alike; the phones only draw what they are told.
 * Pure (layers.test.ts).
 */

export type Title = NonNullable<Sequence['titles']>[number];
export type Music = NonNullable<Sequence['music']>;
export type Transition = NonNullable<Clip['transition']>;
export type TransitionKind = Transition['kind'];

/* ---- movement ------------------------------------------------------------ */

/** A layer at one moment. `x` counts in frame widths; `cut` is how much of its left side is gone. */
export type Pose = { opacity: number; x: number; scale: number; cut: number };
/** A pose at a frame of the film. Between two, everything changes evenly. */
export type Key = Pose & { at: number };

const STILL: Pose = { opacity: 1, x: 0, scale: 1, cut: 0 };
const mix = (a: number, b: number, p: number) => {
  'worklet';
  return a + (b - a) * p;
};

/** Where a layer is at a frame, or null when it isn't showing. It is gone at its last key's frame. */
export function poseAt(keys: readonly Key[], frame: number): Pose | null {
  'worklet';
  const last = keys[keys.length - 1];
  if (!last || frame < keys[0]!.at || frame >= last.at) return null;
  let i = 0;
  while (keys[i + 1]!.at <= frame) i++;
  const a = keys[i]!;
  const b = keys[i + 1]!;
  const p = (frame - a.at) / (b.at - a.at);
  return { opacity: mix(a.opacity, b.opacity, p), x: mix(a.x, b.x, p), scale: mix(a.scale, b.scale, p), cut: mix(a.cut, b.cut, p) };
}

/* ---- transitions --------------------------------------------------------- */

export const TRANSITIONS: readonly { value: TransitionKind; label: string }[] = [
  { value: 'dissolve', label: 'Dissolve' },
  { value: 'black', label: 'Through black' },
  { value: 'flash', label: 'Flash' },
  { value: 'slide', label: 'Slide' },
  { value: 'wipe', label: 'Wipe' },
  { value: 'zoom', label: 'Zoom' },
];
export const TRANSITION_SECONDS = { min: 0.2, max: 1.5, usual: 0.5 } as const;

/** The film can open out of black or a flash. The others need a clip to leave. */
export const opens = (kind: TransitionKind) => kind === 'black' || kind === 'flash';

/** A flat colour over the whole frame, or the last picture of the clip before. */
export type Cover = { id: string; keys: Key[] } & ({ kind: 'colour'; colour: string } | { kind: 'still'; from: number });

/** Slows into its place, as a thing with weight does. Straight lines between nine points look like the curve. */
function eased(at: number, frames: number, pose: (p: number) => Pose): Key[] {
  return Array.from({ length: 9 }, (_, i) => ({ at: at + (frames * i) / 8, ...pose(1 - (1 - i / 8) ** 3) }));
}

/**
 * Each clip's way in, as pictures over the film. The clip before is held on
 * its last frame, so the film keeps its length and every clip its frames.
 */
export function covers(primary: readonly Clip[]): Cover[] {
  const { starts } = clipStarts(primary);
  return primary.flatMap((clip, index): Cover[] => {
    const { transition } = clip;
    if (!transition || (index === 0 && !opens(transition.kind))) return [];
    const at = starts[index]!;
    const wanted = Math.max(1, Math.round(transition.seconds * 24));
    const frames = Math.min(wanted, clipFrames(clip));
    const id = `into-${clip.id}`;
    const still = (keys: Key[]): Cover[] => [{ id, kind: 'still', from: index - 1, keys }];
    switch (transition.kind) {
      case 'dissolve':
        return still([{ ...STILL, at }, { ...STILL, at: at + frames, opacity: 0 }]);
      case 'slide':
        return still(eased(at, frames, (p) => ({ ...STILL, x: 0 - p })));
      case 'wipe':
        return still([{ ...STILL, at }, { ...STILL, at: at + frames, cut: 1 }]);
      case 'zoom':
        return still(eased(at, frames, (p) => ({ ...STILL, scale: 1 + p * 0.6, opacity: 1 - p })));
      case 'flash':
        return [{ id, kind: 'colour', colour: '#FFFFFF', keys: eased(at, frames, (p) => ({ ...STILL, opacity: 1 - p })) }];
      case 'black': {
        // Half of it darkens the clip before, unless this one opens the film.
        const before = index === 0 ? 0 : Math.min(Math.round(wanted / 2), clipFrames(primary[index - 1]!));
        const after = Math.min(wanted - (index === 0 ? 0 : Math.round(wanted / 2)) || 1, clipFrames(clip));
        const down: Key[] = before ? [{ ...STILL, at: at - before, opacity: 0 }] : [];
        return [{ id, kind: 'colour', colour: '#000000', keys: [...down, { ...STILL, at }, { ...STILL, at: at + after, opacity: 0 }] }];
      }
    }
  });
}

/** The first frame that is a clip's own, once the way into it is over: where the playhead goes to show the clip. */
export function clearFrame(primary: readonly Clip[], index: number) {
  const start = clipStarts(primary).starts[index] ?? 0;
  const cover = covers(primary).find((c) => c.id === `into-${primary[index]?.id}`);
  return cover ? Math.min(cover.keys.at(-1)!.at, start + clipFrames(primary[index]!) - 1) : start;
}

/* ---- titles -------------------------------------------------------------- */

export const TITLE_SECONDS = { min: 0.5, max: 10, usual: 3 } as const;
const FADE = 6;

export type TitleStyle = Title['style'];
export const TITLE_STYLES: readonly { value: TitleStyle; label: string }[] = [
  { value: 'poster', label: 'Poster' },
  { value: 'block', label: 'Block' },
  { value: 'plain', label: 'Plain' },
  { value: 'caption', label: 'Caption' },
];

/** The inks a title can be written in, and the one that reads on a block of it. */
export const INKS = [
  { name: 'Cream', ink: '#FFF6E0', on: '#14110C' },
  { name: 'Marigold', ink: '#F6B500', on: '#14110C' },
  { name: 'Vermilion', ink: '#D2271A', on: '#FFF6E0' },
  { name: 'Teal', ink: '#0C4A4C', on: '#FFF6E0' },
  { name: 'Violet', ink: '#5B3DB6', on: '#FFF6E0' },
  { name: 'Black', ink: '#14110C', on: '#FFF6E0' },
] as const;

export function newTitle(id: string, start: number, frames: number): Title {
  return { id, text: '', start, frames, style: 'poster', ink: INKS[0].ink, x: 0, y: 0, scale: 1, angle: 0, fade: true };
}

/** When a title shows: none of it past the film's end. */
export function titleKeys(title: Pick<Title, 'start' | 'frames' | 'fade'>, total: number): Key[] {
  const end = Math.min(total, title.start + title.frames);
  if (end <= title.start) return [];
  if (!title.fade) return [{ ...STILL, at: title.start }, { ...STILL, at: end }];
  const fade = Math.min(FADE, (end - title.start) / 2);
  return [
    { ...STILL, at: title.start, opacity: 0 },
    { ...STILL, at: title.start + fade },
    { ...STILL, at: end - fade },
    { ...STILL, at: end, opacity: 0 },
  ];
}

/** Titles in rows for the strip, so that none hides another. One left past the film's end waits at its last frame. */
export function titleRows(titles: readonly Title[], total: number): Title[][] {
  const rows: Title[][] = [];
  for (const title of [...titles].sort((a, b) => a.start - b.start)) {
    const start = Math.max(0, Math.min(title.start, total - 1));
    const row = rows.find((r) => r.at(-1)!.start + r.at(-1)!.frames <= start);
    if (row) row.push({ ...title, start });
    else rows.push([{ ...title, start }]);
  }
  return rows;
}

/** Titles are laid out as if the frame's shorter side were this long, then sized to the real one. */
export const TITLE_FRAME = 1080;

/** How a title is lettered, in units of a frame TITLE_FRAME on its shorter side. */
export function titleLook({ style, ink }: Pick<Title, 'style' | 'ink'>) {
  const on = INKS.find((i) => i.ink === ink)?.on ?? INKS[0].on;
  switch (style) {
    case 'poster':
      return { face: 'poster' as const, size: 132, ink, ground: null, shadow: true };
    case 'block':
      return { face: 'poster' as const, size: 112, ink: on, ground: ink, shadow: false };
    case 'plain':
      return { face: 'plain' as const, size: 64, ink, ground: null, shadow: true };
    case 'caption':
      return { face: 'plain' as const, size: 48, ink, ground: '#000000A6', shadow: false };
  }
}

/** The widest a line of a title runs before it wraps, in the same units. */
export function titleWidth(aspectRatio: string) {
  const [w = 16, h = 9] = aspectRatio.split(':').map(Number);
  return Math.round(TITLE_FRAME * Math.max(1, w / h) * 0.86);
}

/** How finely a title is drawn, so that one sized up stays sharp. */
export const titleDetail = (scale: number) => (scale > 2 ? 3 : scale > 1.2 ? 2 : 1);

/* ---- music --------------------------------------------------------------- */

export const MUSIC_FADE = 1.5;

/** How loud the music is, `seconds` into a film of `length`, before its own volume. */
export function musicFade(music: Pick<Music, 'fade'>, seconds: number, length: number) {
  if (!music.fade) return 1;
  const fade = Math.min(MUSIC_FADE, length / 2);
  return Math.max(0, Math.min(1, seconds / fade, (length - seconds) / fade));
}

/** How long the music plays under a film: to the end of whichever ends first. */
export const musicLength = (music: Pick<Music, 'start' | 'seconds'>, film: number) => Math.min(film, Math.max(0, music.seconds - music.start));

export const seconds = (frames: number) => toSeconds(frames, { num: 24, den: 1 });
