import * as Crypto from 'expo-crypto';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import type { z } from 'zod';
import { create } from 'zustand';

import type { Catalogue } from '@/api/schema';
import { givenFrom } from '@/lib/library';
import { outlineRequest, outlineSchema, plannedShots, shotListSchema, shotsRequest, storyFrom, upToDate, withShot, withShots, type FilmBrief, type Shot, type ShotPatch, type Story } from '@/lib/story';
import { askClaude, type Ask } from '@/providers/claude';
import { useLibrary } from '@/state/library';

import { getFilm, notify, serial, updateFilm, type Film } from './films';
import { useKeys } from './keys';
import { removePicture, removePoster } from './media';
import { readDoc, writeDoc } from './store';

/**
 * The film's story, written by Claude and kept on the phone. Writing goes
 * scene by scene and each finished scene is saved at once, so stopping, a
 * dropped connection or closing the app loses only the scene in hand.
 */

/** Long films are written this many scenes at a time, so nobody pays for shots they may never make. */
export const SCENES_AT_ONCE = 8;

export type Writing = { film: string; scene: string | null };
type WriterState = { writing: Writing | null; failed: { film: string; message: string } | null };

export const useWriter = create<WriterState>(() => ({ writing: null, failed: null }));

const docKey = (film: string) => `story-${film}`;
const AWAKE = 'story';
let abort: AbortController | null = null;

export async function getStory(film: string) {
  const story = await readDoc<Story>(docKey(film));
  return story && upToDate(story);
}

function change(film: string, edit: (story: Story | null) => Story) {
  return serial(docKey(film), async () => {
    const before = await getStory(film);
    const next = edit(before);
    await writeDoc(docKey(film), next);
    dropStills(before, next);
    notify(film, 'story');
    return next;
  });
}

/** Sheets and stills no shot uses any more. */
function dropStills(before: Story | null, now: Story) {
  const used = (shot: Shot) => [shot.still, shot.sheet].filter((x): x is string => Boolean(x));
  const kept = new Set(plannedShots(now).flatMap((p) => used(p.shot)));
  for (const { shot } of plannedShots(before)) for (const picture of used(shot)) if (!kept.has(picture)) removePicture(picture);
}

/** The film's picks, looked up in the catalogue. */
export function briefOf(film: Film, catalogue: Catalogue): FilmBrief {
  const genre = catalogue.genres.find((g) => g.id === film.genre);
  const format = catalogue.formats.find((f) => f.id === film.format);
  const director = catalogue.director_styles.find((d) => d.id === film.director);
  if (!genre || !format || !director) throw new Error('This film’s genre, format or director is no longer in the app.');
  return { logline: film.logline, language: film.language, minutes: film.minutes, aspect_ratio: film.aspect_ratio, genre, format, director, cast: givenFrom(film.cast, useLibrary.getState().items) };
}

async function run(film: string, work: (signal: AbortSignal) => Promise<void>) {
  if (useWriter.getState().writing) return;
  const mine = new AbortController();
  abort = mine;
  useWriter.setState({ writing: { film, scene: null }, failed: null });
  // A locked screen would cut Claude off mid-scene.
  void activateKeepAwakeAsync(AWAKE).catch(() => undefined);
  try {
    await work(mine.signal);
  } catch (e) {
    if (!mine.signal.aborted) {
      useWriter.setState({ failed: { film, message: e instanceof Error && e.message ? e.message : 'The crew couldn’t finish.' } });
    }
  } finally {
    abort = null;
    void deactivateKeepAwake(AWAKE).catch(() => undefined);
    useWriter.setState({ writing: null });
  }
}

async function ask<T>(shape: z.ZodType<T>, question: Ask) {
  const { json, usd } = await askClaude(useKeys.getState(), question);
  const checked = shape.safeParse(json);
  if (!checked.success) throw new Error('Claude’s answer came back incomplete. Try again.');
  return { reply: checked.data, usd };
}

async function writeShots(brief: FilmBrief, film: string, story: Story, sceneId: string, signal: AbortSignal) {
  useWriter.setState({ writing: { film, scene: sceneId } });
  const { reply, usd } = await ask(shotListSchema, { ...shotsRequest(brief, story, sceneId), signal });
  return change(film, (now) => {
    if (!now) throw new Error('This film is no longer on this phone.');
    return withShots(now, sceneId, reply, brief.format.id, Crypto.randomUUID, usd);
  });
}

/** Write the next scenes that have no shots yet. */
async function writeRest(brief: FilmBrief, film: string, story: Story, signal: AbortSignal) {
  let now = story;
  for (const scene of story.scenes.filter((s) => !s.shots).slice(0, SCENES_AT_ONCE)) now = await writeShots(brief, film, now, scene.id, signal);
}

/** Write the story from the idea, replacing any story there is, then its shots. */
export function writeStory(film: Film, catalogue: Catalogue) {
  return run(film.id, async (signal) => {
    const brief = briefOf(film, catalogue);
    const { reply, usd } = await ask(outlineSchema, { ...outlineRequest(brief), signal });
    await getFilm(film.id);
    const story = await change(film.id, (old) => storyFrom(reply, Crypto.randomUUID, usd + (old?.cost_usd ?? 0)));
    // A new story has other faces, so its poster is drawn afresh.
    if (film.poster) removePoster(film.poster);
    await updateFilm(film.id, { poster: undefined, ...(story.title ? { title: story.title } : {}) });
    await writeRest(brief, film.id, story, signal);
  });
}

export function continueStory(film: Film, catalogue: Catalogue) {
  return run(film.id, async (signal) => {
    const story = await getStory(film.id);
    if (story) await writeRest(briefOf(film, catalogue), film.id, story, signal);
  });
}

export function rewriteScene(film: Film, catalogue: Catalogue, sceneId: string) {
  return run(film.id, async (signal) => {
    const story = await getStory(film.id);
    if (story) await writeShots(briefOf(film, catalogue), film.id, story, sceneId, signal);
  });
}

export const stopWriting = () => abort?.abort();

export const editShot = (film: string, shotId: string, patch: ShotPatch) =>
  change(film, (story) => {
    if (!story) throw new Error('This film has no story yet.');
    return withShot(story, shotId, patch);
  });
