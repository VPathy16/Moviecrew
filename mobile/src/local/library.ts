import * as Crypto from 'expo-crypto';

import { DRAWN_RATIO, drawPrompt, photoOf, type Kind, type LibraryItem } from '@/lib/library';
import { together } from '@/lib/together';
import { drawPicture } from '@/providers/openrouter';
import { dropItem, findItem, markDrawing, putItem, useLibrary } from '@/state/library';
import { forgetPerformer } from '@/state/motion';

import { changeCast } from './films';
import { openRouterKey } from './keys';
import { asDataUrl, keepPicture, pictureUri, removePicture, saveDataUrl } from './media';
import { pick, type From } from './pick';

/** Adding, drawing and removing library entries, and casting them in films. Every change is kept at once. */

export function addItem(kind: Kind, start: Partial<Pick<LibraryItem, 'name' | 'look'>> = {}) {
  const item: LibraryItem = { id: Crypto.randomUUID(), kind, name: '', look: '', picture: null, drawn: false, ...start, created: Date.now() };
  putItem(item);
  return item;
}

export function changeItem(id: string, patch: Partial<Pick<LibraryItem, 'name' | 'look'>>) {
  const item = findItem(id);
  if (item) putItem({ ...item, ...patch });
}

/** Each picture is a new file, so no screen shows the old one from its cache. */
async function setPicture(id: string, uri: string, drawn: boolean) {
  const picture = Crypto.randomUUID();
  await keepPicture(picture, uri);
  const item = findItem(id);
  if (!item) return removePicture(picture);
  // A drawing keeps the photo it came from, so it can be drawn again or taken back. A new photo replaces everything.
  const photo = drawn ? photoOf(item) : picture;
  putItem({ ...item, picture, drawn, photo });
  for (const old of new Set([item.picture, item.photo])) if (old && old !== photo) removePicture(old);
}

/** Go back from the drawing to the photo it was made from. */
export function restorePhoto(id: string) {
  const item = findItem(id);
  if (!item?.photo || item.picture === item.photo) return;
  putItem({ ...item, picture: item.photo, drawn: false });
  if (item.picture) removePicture(item.picture);
}

/** Photograph it or choose a photo. False when the person backs out. */
export async function photograph(id: string, from: From) {
  const asset = await pick(from, { mediaTypes: ['images'], quality: 1 });
  if (!asset) return false;
  await setPicture(id, asset.uri, false);
  markDrawing(id, false);
  return true;
}

/** Draws the entry from its words, and from its photo or last drawing when it has one. It carries on if the screen closes. */
export async function draw(id: string, style?: string) {
  const item = findItem(id);
  if (!item) return;
  markDrawing(id, true);
  try {
    const source = photoOf(item) ?? item.picture;
    const from = source ? await asDataUrl(pictureUri(source)) : null;
    const picture = await drawPicture(openRouterKey(), drawPrompt(item, { from: from !== null, style }), from ? [from] : [], DRAWN_RATIO[item.kind]);
    await setPicture(id, await saveDataUrl(`draw-${id}`, picture), true);
    markDrawing(id, false);
  } catch (e) {
    markDrawing(id, false, e instanceof Error && e.message ? e.message : 'The picture couldn’t be drawn. Try again.');
  }
}

export function removeItem(id: string) {
  const item = findItem(id);
  dropItem(id);
  forgetPerformer(id);
  for (const file of new Set([item?.picture, item?.photo])) if (file) removePicture(file);
}

/** A part of a film's story that has no library entry yet. */
export type Part = { ref: string; kind: Kind; name: string; look: string };

/** Adds the part to the library as Claude described it, and casts it. */
export async function addPart(film: string, part: Part) {
  const item = addItem(part.kind, { name: part.name, look: part.look });
  await changeCast(film, { [part.ref]: item.id });
  return item;
}

/** Adds and draws several parts, a few at a time. The first refusal stops the rest, and its reason comes back. */
export async function drawParts(film: string, parts: readonly Part[], style?: string, stopped: () => boolean = () => false): Promise<string | null> {
  const items: LibraryItem[] = [];
  for (const part of parts) items.push(await addPart(film, part));
  let failed: string | null = null;
  await together(items, async ({ id }) => {
    if (failed || stopped()) return;
    await draw(id, style);
    failed ??= useLibrary.getState().failed[id] ?? null;
  });
  return failed;
}

/** Forgets an entry that was opened and closed with nothing in it. */
export function removeIfBlank(id: string) {
  const item = findItem(id);
  if (item && !item.picture && !item.name.trim() && !item.look.trim()) removeItem(id);
}
