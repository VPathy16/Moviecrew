import * as Crypto from 'expo-crypto';

import type { Clip, Sequence, SequenceState } from '@/api/schema';
import type { Cast } from '@/lib/library';
import { applyAll, emptySequence, placementCommands, wholeRemakes, type Command, type Placement } from '@/lib/sequence';
import { plannedShots, type Story } from '@/lib/story';

import { removeMedia, removePicture, removePoster } from './media';
import { readDoc, removeDoc, writeDoc } from './store';

/**
 * Films, kept on the phone. A film is its picks (genre, format, director,
 * story), a timeline with numbered revisions for undo, and the generation
 * jobs that feed it. Every change to one film runs in turn, so a shot
 * landing from the job runner never races an edit the person is making.
 * Screens hear about changes through `onFilmChange`.
 */

export type Film = {
  id: string;
  title: string;
  logline: string;
  genre: string;
  format: string;
  director: string;
  language: string;
  minutes: number;
  aspect_ratio: string;
  created: number;
  updated: number;
  /** The first clip's media, for the poster on the home screen. */
  cover: string | null;
  /** Which library entries play the story's parts. */
  cast?: Cast;
  /** The leads cut out for the poster: a picture on the phone, null when it couldn't be made, absent when it was never tried. */
  poster?: string | null;
};

export type MediaInfo = { frames: number; duration_s: number };

type Past = { revision: number; label: string; sequence: Sequence };

type Timeline = {
  revision: number;
  sequence: Sequence;
  media: Record<string, MediaInfo>;
  /** Earlier revisions, newest last, for undo. */
  history: Past[];
  /** What undo took back, newest last, until something else is changed. */
  undone?: Past[];
  /** Shots made again were given back their full length, or there were none to mend. Done once, so an undo of it holds. */
  mended?: boolean;
};

const HISTORY = 50;
const INDEX = 'films';
const timelineKey = (id: string) => `timeline-${id}`;

export class StaleEditError extends Error {
  constructor() {
    super('The timeline changed while you were editing. Showing the latest version.');
    this.name = 'StaleEditError';
  }
}

/* ---- change notifications ---------------------------------------------- */

type What = 'films' | 'timeline' | 'jobs' | 'exports' | 'story';
const listeners = new Set<(film: string, what: What) => void>();

export function onFilmChange(listener: (film: string, what: What) => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function notify(film: string, what: What) {
  for (const listener of listeners) listener(film, what);
}

/* ---- one change at a time per film -------------------------------------- */

const locks = new Map<string, Promise<unknown>>();

export function serial<T>(film: string, work: () => Promise<T>): Promise<T> {
  const run = (locks.get(film) ?? Promise.resolve()).catch(() => undefined).then(work);
  locks.set(film, run);
  return run;
}

/* ---- films --------------------------------------------------------------- */

export async function listFilms() {
  return ((await readDoc<Film[]>(INDEX)) ?? []).sort((a, b) => b.updated - a.updated);
}

export async function getFilm(id: string) {
  const film = (await listFilms()).find((f) => f.id === id);
  if (!film) throw new Error('This film is no longer on this phone.');
  return film;
}

export type NewFilm = Omit<Film, 'id' | 'created' | 'updated' | 'cover' | 'poster'>;

export function createFilm(input: NewFilm) {
  return serial(INDEX, async () => {
    const now = Date.now();
    const film: Film = { ...input, id: Crypto.randomUUID(), created: now, updated: now, cover: null };
    const timeline: Timeline = { revision: 1, sequence: emptySequence(input.aspect_ratio), media: {}, history: [] };
    await writeDoc(timelineKey(film.id), timeline);
    await writeDoc(INDEX, [...((await readDoc<Film[]>(INDEX)) ?? []), film]);
    notify(film.id, 'films');
    return film;
  });
}

export function updateFilm(id: string, patch: Partial<Omit<Film, 'id' | 'created'>>) {
  return serial(INDEX, async () => {
    const films = (await readDoc<Film[]>(INDEX)) ?? [];
    await writeDoc(
      INDEX,
      films.map((f) => (f.id === id ? { ...f, ...patch, updated: Date.now() } : f)),
    );
    notify(id, 'films');
  });
}

/** Cast library entries in the film's parts, or clear a part with null. */
export function changeCast(id: string, patch: Record<string, string | null>) {
  return serial(INDEX, async () => {
    const films = (await readDoc<Film[]>(INDEX)) ?? [];
    const cast = (old: Cast = {}): Cast => Object.fromEntries(Object.entries({ ...old, ...patch }).filter((e): e is [string, string] => e[1] !== null));
    await writeDoc(
      INDEX,
      films.map((f) => (f.id === id ? { ...f, cast: cast(f.cast), updated: Date.now() } : f)),
    );
    notify(id, 'films');
  });
}

export function deleteFilm(id: string) {
  return serial(INDEX, async () => {
    const films = (await readDoc<Film[]>(INDEX)) ?? [];
    await writeDoc(INDEX, films.filter((f) => f.id !== id));
    // Its own pictures and videos go too. People and places stay in the library.
    const poster = films.find((f) => f.id === id)?.poster;
    if (poster) removePoster(poster);
    for (const { shot } of plannedShots(await readDoc<Story>(`story-${id}`))) if (shot.still) removePicture(shot.still);
    Object.keys((await readTimeline(id)).media).forEach(removeMedia);
    await removeDoc(timelineKey(id));
    await removeDoc(`jobs-${id}`);
    await removeDoc(`story-${id}`);
    notify(id, 'films');
  });
}

/* ---- timeline ------------------------------------------------------------ */

async function readTimeline(id: string): Promise<Timeline> {
  return (await readDoc<Timeline>(timelineKey(id))) ?? { revision: 1, sequence: emptySequence(), media: {}, history: [] };
}

const stateOf = (t: Timeline): SequenceState => ({ revision: t.revision, sequence: t.sequence, media: t.media, can_undo: t.history.length > 0, can_redo: Boolean(t.undone?.length) });

export async function getTimeline(id: string) {
  return stateOf(await readTimeline(id));
}

async function save(id: string, t: Timeline, previous: Sequence, label: string, cover?: string | null) {
  const next: Timeline = {
    ...t,
    revision: t.revision + 1,
    history: [...t.history, { revision: t.revision, label, sequence: previous }].slice(-HISTORY),
    undone: [],
  };
  await writeDoc(timelineKey(id), next);
  notify(id, 'timeline');
  const first = next.sequence.primary[0]?.takes[0]?.media_id ?? null;
  await updateFilm(id, cover !== undefined ? { cover } : { cover: first });
  return stateOf(next);
}

/**
 * Apply commands made against `baseRevision`. A stale base is refused, so
 * an edit made on an out-of-date screen never undoes a shot that landed
 * meanwhile. `baseRevision` null skips the check (the job runner).
 */
export function commit(id: string, baseRevision: number | null, commands: readonly Command[], label: string, media: Record<string, MediaInfo> = {}) {
  return serial(id, async () => {
    const t = await readTimeline(id);
    if (baseRevision !== null && baseRevision !== t.revision) throw new StaleEditError();
    const allMedia = { ...t.media, ...media };
    const frames = Object.fromEntries(Object.entries(allMedia).map(([k, v]) => [k, v.frames]));
    const sequence = applyAll(t.sequence, commands, frames);
    return save(id, { ...t, sequence, media: allMedia }, t.sequence, label);
  });
}

/** Undo or redo: that timeline comes back as a new revision, and the one it replaces can be stepped back to. */
export function step(id: string, way: 'undo' | 'redo') {
  return serial(id, async () => {
    const t = await readTimeline(id);
    const { history, undone = [] } = t;
    const to = (way === 'undo' ? history : undone).at(-1);
    if (!to) throw new Error(`Nothing to ${way}.`);
    const now: Past = { revision: t.revision, label: to.label, sequence: t.sequence };
    const next: Timeline = {
      ...t,
      revision: t.revision + 1,
      sequence: to.sequence,
      history: way === 'undo' ? history.slice(0, -1) : [...history, now],
      undone: way === 'undo' ? [...undone, now] : undone.slice(0, -1),
    };
    await writeDoc(timelineKey(id), next);
    notify(id, 'timeline');
    return stateOf(next);
  });
}

/** Give shots made again before 1.11.1 back the length they were made at. */
export function mendRemakes(id: string, remade: readonly string[]) {
  return serial(id, async () => {
    const t = await readTimeline(id);
    if (t.mended || !remade.length) return;
    const frames = Object.fromEntries(Object.entries(t.media).map(([k, v]) => [k, v.frames]));
    const sequence = wholeRemakes(t.sequence, new Set(remade), frames);
    if (sequence === t.sequence) await writeDoc(timelineKey(id), { ...t, mended: true });
    else await save(id, { ...t, sequence, mended: true }, t.sequence, 'Show shots at full length');
  });
}

/** Put a finished video on the timeline, unless a clip with its id is already there. */
export function placeClip(id: string, clip: Clip, place: Placement, canvas: { aspect_ratio: string; resolution: string }, media: Record<string, MediaInfo>) {
  return serial(id, async () => {
    const t = await readTimeline(id);
    const media_id = clip.takes[0]?.media_id;
    if (t.sequence.primary.some((c) => c.id === clip.id || (place.mode === 'take' && c.takes.some((x) => x.media_id === media_id)))) return stateOf(t);
    const allMedia = { ...t.media, ...media };
    const frames = Object.fromEntries(Object.entries(allMedia).map(([k, v]) => [k, v.frames]));
    const sequence = applyAll(t.sequence, placementCommands(t.sequence, place, clip, canvas), frames);
    return save(id, { ...t, sequence, media: allMedia }, t.sequence, place.mode === 'take' ? 'Add new version' : 'Add generated shot');
  });
}
