import * as Crypto from 'expo-crypto';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { create } from 'zustand';

import type { Catalogue } from '@/api/schema';
import { groundFor, partsShown, posterPrompt, sheetLayout, sheetPrompt, type StillReference } from '@/lib/board';
import { castItems, givenFrom } from '@/lib/library';
import { boardPicture, dressed, plannedShots, storyParts, type PlannedShot, type Story } from '@/lib/story';
import { together } from '@/lib/together';
import { drawPicture, IMAGE_MODEL } from '@/providers/openrouter';
import { useLibrary } from '@/state/library';

import { getFilm, getTimeline, updateFilm, type Film } from './films';
import { openRouterKey } from './keys';
import { drawParts } from './library';
import { asDataUrl, keepPicture, keepPoster, pictureUri, saveDataUrl } from './media';
import { continueStory, editShot, getStory, stopWriting, useWriter, writeStory } from './story';

/**
 * Turns an idea into a picture board: the story is written, the cast and
 * places are drawn, then one still for every shot and the leads for the
 * poster. Everything is saved as it is made, so a stop or a refusal keeps
 * what is done, and starting again carries on from there.
 */

export type Step = 'story' | 'cast' | 'stills' | 'poster';
type BoardState = {
  running: { film: string; step: Step; done: number; total: number; stopping: boolean } | null;
  failed: { film: string; message: string } | null;
  /** Shots whose still is being drawn. */
  drawing: Record<string, true>;
};

export const useBoard = create<BoardState>(() => ({ running: null, failed: null, drawing: {} }));

const AWAKE = 'board';
const at = (patch: Partial<NonNullable<BoardState['running']>>) => useBoard.setState((s) => ({ running: s.running && { ...s.running, ...patch } }));
const stopped = () => useBoard.getState().running?.stopping ?? true;
const messageOf = (e: unknown) => (e instanceof Error && e.message ? e.message : 'The picture couldn’t be drawn. Try again.');

export function stopBoard() {
  at({ stopping: true });
  stopWriting();
}

/** Do whatever the board still needs, writing the next scenes when every written one has its pictures. */
export async function makeBoard(film: Film, catalogue: Catalogue) {
  if (useBoard.getState().running || useWriter.getState().writing) return;
  useBoard.setState({ running: { film: film.id, step: 'story', done: 0, total: 0, stopping: false }, failed: null });
  void activateKeepAwakeAsync(AWAKE).catch(() => undefined);
  try {
    await write(film, catalogue);
    if (!stopped()) await cast(film.id);
    if (!stopped()) await stills(film.id);
    if (!stopped()) await poster(film.id);
  } catch (e) {
    useBoard.setState({ failed: { film: film.id, message: messageOf(e) } });
  } finally {
    void deactivateKeepAwake(AWAKE).catch(() => undefined);
    useBoard.setState({ running: null });
  }
}

/** The film's story in its library cast's looks, with everything a picture needs. */
async function scene(film: string) {
  const { cast: parts, aspect_ratio, poster: leads } = await getFilm(film);
  const story = await getStory(film);
  if (!story) throw new Error('This film has no story yet.');
  const items = useLibrary.getState().items;
  return { story, seen: dressed(story, givenFrom(parts, items)), cast: castItems(parts, items), aspect_ratio, leads };
}

async function write(film: Film, catalogue: Catalogue) {
  const story = await getStory(film.id);
  const undrawn = plannedShots(story).some((p) => !boardPicture(p.shot));
  if (story && (undrawn || story.scenes.every((s) => s.shots))) return;
  await (story ? continueStory : writeStory)(film, catalogue);
  const problem = useWriter.getState().failed;
  if (problem?.film === film.id && !stopped()) throw new Error(problem.message);
}

async function cast(film: string) {
  const { story, cast: known } = await scene(film);
  const missing = storyParts(story).filter((p) => p.look.trim() && !known.some((c) => c.ref === p.ref));
  if (!missing.length) return;
  at({ step: 'cast', done: 0, total: missing.length });
  const problem = await drawParts(film, missing, story.look, stopped);
  if (problem) throw new Error(problem);
}

async function stills(film: string) {
  const { story } = await scene(film);
  const made = new Set((await getTimeline(film)).sequence.primary.map((c) => c.story_shot));
  const wanted = plannedShots(story).filter((p) => !boardPicture(p.shot) && !made.has(p.shot.id));
  if (!wanted.length) return;
  at({ step: 'stills', done: 0, total: wanted.length });
  // A scene's shots are drawn in order, each from the one before; scenes don't wait for each other.
  const scenes = [...new Set(wanted.map((p) => p.scene.id))].map((id) => wanted.filter((p) => p.scene.id === id));
  let failed: unknown;
  await together(scenes, async (shots) => {
    for (const { shot } of shots) {
      if (failed || stopped()) return;
      try {
        await drawSheet(film, shot.id);
        at({ done: (useBoard.getState().running?.done ?? 0) + 1 });
      } catch (e) {
        failed ??= e;
      }
    }
  });
  if (failed) throw failed;
}

/** Draws one shot's storyboard sheet, from its cast's pictures and the sheet before it. */
async function drawSheet(film: string, shotId: string) {
  useBoard.setState((s) => ({ drawing: { ...s.drawing, [shotId]: true } }));
  try {
    const { story, seen, cast: known, aspect_ratio } = await scene(film);
    const planned = plannedShots(seen);
    const index = planned.findIndex((p) => p.shot.id === shotId);
    const shot = planned[index];
    if (!shot) return;
    const parts = partsShown(storyParts(story, shot)).flatMap((p) => {
      const picture = known.find((c) => c.ref === p.ref)?.item.picture;
      return picture ? [{ ref: p.ref, name: p.name, kind: p.kind as StillReference['kind'], picture }] : [];
    });
    const before = sheetBefore(planned, index);
    const pictures = before ? [...parts, { name: '', kind: 'before' as const, picture: before }] : parts;
    const layout = sheetLayout(shot.shot.seconds, aspect_ratio);
    const drawn = await drawPicture(
      openRouterKey(),
      sheetPrompt(seen, shot, pictures, layout),
      await Promise.all(pictures.map((p) => asDataUrl(pictureUri(p.picture)))),
      layout.ratio,
      IMAGE_MODEL,
      '2K',
    );
    const sheet = Crypto.randomUUID();
    await keepPicture(sheet, await saveDataUrl(`sheet-${shotId}`, drawn));
    // A frame drawn from the old sheet no longer matches it.
    await editShot(film, shotId, { sheet, still: undefined });
  } finally {
    useBoard.setState((s) => {
      const { [shotId]: _done, ...drawing } = s.drawing;
      return { drawing };
    });
  }
}

/** The sheet (or an older version's still) of the shot before, in the same scene. */
function sheetBefore(planned: readonly PlannedShot[], index: number) {
  const last = planned[index - 1];
  return last?.scene.id === planned[index]?.scene.id && last ? boardPicture(last.shot) : undefined;
}

/** Draw one shot's sheet again, after its words changed or because it came out wrong. */
export async function redraw(film: string, shotId: string) {
  useBoard.setState({ failed: null });
  try {
    await drawSheet(film, shotId);
  } catch (e) {
    useBoard.setState({ failed: { film, message: messageOf(e) } });
  }
}

/** The one or two people the film shows most. */
function leadsOf(story: Story) {
  const shots = plannedShots(story);
  const seen = (id: string) => shots.filter((p) => p.shot.character_ids.includes(id)).length;
  return [...story.characters].sort((a, b) => seen(b.id) - seen(a.id)).filter((c) => seen(c.id)).slice(0, 2);
}

/** Draws the leads for the poster once. The film is whole without them, so a failure only means a plainer poster. */
async function poster(film: string) {
  const { seen, cast: known, leads: tried } = await scene(film);
  const leads = leadsOf(seen);
  if (tried !== undefined || !leads.length) return;
  at({ step: 'poster', done: 0, total: 1 });
  let made: string | null = null;
  try {
    // People with a picture first, so the pictures match the names in order.
    const pictureOf = (id: string) => known.find((c) => c.ref === id)?.item.picture;
    const people = [...leads].sort((a, b) => Number(!pictureOf(a.id)) - Number(!pictureOf(b.id)));
    const pictures = people.flatMap((p) => pictureOf(p.id) ?? []);
    const ground = groundFor(people.map((p) => p.description));
    const drawn = await drawPicture(
      openRouterKey(),
      posterPrompt(seen, people.map((p) => ({ name: p.name, look: p.description })), ground, pictures.length),
      await Promise.all(pictures.map((p) => asDataUrl(pictureUri(p)))),
      '4:3',
    );
    const id = Crypto.randomUUID();
    if (await keepPoster(id, await saveDataUrl(`poster-${film}`, drawn), ground)) made = id;
  } catch {
    // Left as null.
  }
  await updateFilm(film, { poster: made });
}
