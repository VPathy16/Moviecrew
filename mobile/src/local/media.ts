import { Directory, File, Paths } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { createVideoPlayer } from 'expo-video';

import type { Ground } from '@/lib/board';
import { motionFrame } from '@/lib/motion';

import { cutOut, exportFilm, frameAt } from '../../modules/film-video';

/**
 * Video and picture files on the phone: finished shots downloaded into the
 * app's documents, frames grabbed from them for extensions and filmstrips.
 * The browser build uses media.web.ts.
 */

const videos = new Directory(Paths.document, 'moviecrew', 'media');
const pictures = new Directory(Paths.document, 'moviecrew', 'people');
const frames = new Directory(Paths.cache, 'moviecrew-frames');

const ensure = (dir: Directory) => {
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
};

/** Songs keep the ending of the file they came from, because iOS goes by it; every video is an MP4. */
const nameOf = (mediaId: string) => (mediaId.includes('.') ? mediaId : `${mediaId}.mp4`);

export function mediaUri(mediaId: string) {
  return new File(videos, nameOf(mediaId)).uri;
}

export async function downloadVideo(mediaId: string, url: string, headers?: Record<string, string>) {
  ensure(videos);
  const file = await File.downloadFileAsync(url, new File(videos, `${mediaId}.mp4`), { headers, idempotent: true });
  return file.uri;
}

/** Keep a video from the camera or gallery, or a song from the phone's files. */
export async function importMedia(mediaId: string, uri: string) {
  ensure(videos);
  const file = new File(videos, nameOf(mediaId));
  await new File(uri).copy(file);
  return file.uri;
}

/** Part of a video, in seconds. `edit` is for a shot a model will change rather than copy, so it keeps its sound and detail. */
export type Part = { start: number; end: number; ratio: string; edit?: boolean };

/** Makes a small MP4 of part of a video, lends it out, then deletes it. */
async function withMovement<T>(mediaId: string, { start, end, ratio, edit = false }: Part, sharp: boolean, lend: (file: File) => Promise<T>) {
  ensure(frames);
  const file = new File(frames, `${mediaId}-send.mp4`);
  try {
    await exportFilm({ clips: [{ uri: mediaUri(mediaId), start, end, mute: !edit, cover: true }], output: file.uri, upright: true, ...motionFrame(ratio, sharp) }, () => undefined).catch(() => {
      throw new Error('Your phone couldn’t prepare this video. Keep a shorter part of it, or try another one.');
    });
    return await lend(new File(file.uri));
  } finally {
    if (file.exists) file.delete();
  }
}

/** Part of a video in a data: URL, ready to send. */
export const movementDataUrl = (mediaId: string, part: Part) => withMovement(mediaId, part, false, async (file) => `data:video/mp4;base64,${await file.base64()}`);

/** Sends part of a video, or the untouched file, to an upload address. Answers with the HTTP status. */
export function uploadVideo(mediaId: string, part: Part | null, url: string) {
  const send = async (file: File) => (await file.upload(url, { httpMethod: 'PUT', headers: { 'Content-Type': 'video/mp4' } })).status;
  return part ? withMovement(mediaId, part, part.edit === true, send) : send(new File(videos, `${mediaId}.mp4`));
}

const PICTURE_SIDE = 1280;

export const pictureUri = (id: string) => new File(pictures, `${id}.jpg`).uri;

/** Keep a library picture, upright and small enough to send. */
export async function keepPicture(id: string, uri: string) {
  ensure(pictures);
  const photo = await ImageManipulator.manipulate(uri).renderAsync();
  const side = photo.width >= photo.height ? { width: PICTURE_SIDE } : { height: PICTURE_SIDE };
  const small = Math.max(photo.width, photo.height) > PICTURE_SIDE ? await ImageManipulator.manipulate(photo).resize(side).renderAsync() : photo;
  const saved = await small.saveAsync({ format: SaveFormat.JPEG, compress: 0.9 });
  await new File(saved.uri).move(new File(pictures, `${id}.jpg`));
}

export function removePicture(id: string) {
  const file = new File(pictures, `${id}.jpg`);
  if (file.exists) file.delete();
}

export const posterUri = (id: string) => new File(pictures, `${id}.png`).uri;

/** Cuts the figures off a picture's flat ground and keeps them. False when the ground wasn't flat enough to tell. */
export async function keepPoster(id: string, uri: string, ground: Ground) {
  ensure(pictures);
  return cutOut(uri, posterUri(id), ground);
}

export function removePoster(id: string) {
  const file = new File(pictures, `${id}.png`);
  if (file.exists) file.delete();
}

export function removeMedia(mediaId: string) {
  const file = new File(videos, nameOf(mediaId));
  if (file.exists) file.delete();
}

/** The video's length in seconds, measured by the phone's player; null if it can't tell within 25 s, which a cold phone can need for a big file. */
export function probeDuration(uri: string): Promise<number | null> {
  return new Promise((resolve) => {
    const player = createVideoPlayer({ uri });
    const done = (value: number | null) => {
      clearTimeout(timer);
      subscription.remove();
      player.release();
      resolve(value && Number.isFinite(value) && value > 0 ? value : null);
    };
    const subscription = player.addListener('sourceLoad', ({ duration }) => done(duration));
    const timer = setTimeout(() => done(player.duration || null), 25_000);
  });
}

/** A still of the video's exact frame at `seconds`, as a file on the phone. */
export function grabFrame(uri: string, seconds: number, quality = 0.92, maxSide?: number) {
  return frameAt(uri, Math.max(0, seconds), { quality, maxSide });
}

const tiles = new Map<string, Promise<string>>();

/** A small still for a filmstrip tile, cached by media and second. Screens that ask at once share one file write. */
export function filmstripTile(mediaId: string, second: number) {
  const name = `${mediaId}-at-${second}.jpg`;
  const running = tiles.get(name);
  if (running) return running;
  const tile = makeTile(mediaId, second, name).finally(() => tiles.delete(name));
  tiles.set(name, tile);
  return tile;
}

const makeTile = (mediaId: string, second: number, name: string) => keepFrame(name, () => grabFrame(mediaUri(mediaId), second + 0.5, 0.6, 240));

/** The frame of a video at `seconds`, whole and sharp, for a transition to hold on. */
export const heldFrame = (mediaId: string, seconds: number) => keepFrame(`${mediaId}-held-${Math.round(seconds * 1000)}.jpg`, () => grabFrame(mediaUri(mediaId), seconds, 0.95));

async function keepFrame(name: string, make: () => Promise<string>) {
  ensure(frames);
  const cached = new File(frames, name);
  if (cached.exists) return cached.uri;
  const still = new File(await make());
  await still.move(cached, { overwrite: true });
  return cached.uri;
}

/** A picture file as a data: URL, the form providers accept for frames. */
export async function asDataUrl(uri: string) {
  if (uri.startsWith('data:')) return uri;
  return `data:image/jpeg;base64,${await new File(uri).base64()}`;
}

/** Keep a data: URL picture (a drawn starting frame) as a file. */
export async function saveDataUrl(name: string, dataUrl: string) {
  ensure(frames);
  const comma = dataUrl.indexOf(',');
  const file = new File(frames, `${name}.${dataUrl.slice(5, comma).includes('png') ? 'png' : 'jpg'}`);
  if (file.exists) file.delete();
  file.create();
  await file.write(dataUrl.slice(comma + 1), { encoding: 'base64' });
  return file.uri;
}
