/**
 * Browser build of media.ts, used for previews of the app on a computer.
 * Videos are kept by address (the browser can't keep downloads between
 * visits), and stills come from a <video> drawn onto a canvas.
 */

import type { Ground } from '@/lib/board';

const KEY = 'moviecrew:media';
const uris: Record<string, string> = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? '{}');
const tiles = new Map<string, Promise<string>>();

const remember = (mediaId: string, uri: string) => {
  uris[mediaId] = uri;
  globalThis.localStorage?.setItem(KEY, JSON.stringify(uris));
};

export function mediaUri(mediaId: string) {
  return uris[mediaId] ?? '';
}

export async function downloadVideo(mediaId: string, url: string, headers?: Record<string, string>) {
  if (headers) {
    const blob = await (await fetch(url, { headers })).blob();
    const local = URL.createObjectURL(blob);
    uris[mediaId] = local;
    return local;
  }
  remember(mediaId, url);
  return url;
}

export function removeMedia(mediaId: string) {
  delete uris[mediaId];
  globalThis.localStorage?.setItem(KEY, JSON.stringify(uris));
}

function load(uri: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.crossOrigin = 'anonymous';
    video.muted = true;
    video.preload = 'auto';
    video.onloadeddata = () => resolve(video);
    video.onerror = () => reject(new Error('Could not open the video.'));
    video.src = uri;
  });
}

export async function probeDuration(uri: string) {
  try {
    return (await load(uri)).duration || null;
  } catch {
    return null;
  }
}

export async function grabFrame(uri: string, seconds: number, quality = 0.92, width?: number) {
  const video = await load(uri);
  await new Promise<void>((resolve) => {
    video.onseeked = () => resolve();
    video.currentTime = Math.min(Math.max(0, seconds), Math.max(0, video.duration - 0.05));
  });
  const scale = width ? width / video.videoWidth : 1;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', quality);
}

export function filmstripTile(mediaId: string, second: number) {
  const key = `${mediaId}-${second}`;
  if (!tiles.has(key)) tiles.set(key, grabFrame(mediaUri(mediaId), second + 0.5, 0.6, 160));
  return tiles.get(key)!;
}

const held = new Map<string, Promise<string>>();

export function heldFrame(mediaId: string, seconds: number) {
  const key = `${mediaId}-${seconds}`;
  if (!held.has(key)) held.set(key, grabFrame(mediaUri(mediaId), seconds, 0.95));
  return held.get(key)!;
}

export async function asDataUrl(uri: string) {
  return uri;
}

export async function saveDataUrl(_name: string, dataUrl: string) {
  return dataUrl;
}

/** For previews only: register a video by address, as if it had been downloaded. */
export function adoptMedia(mediaId: string, uri: string) {
  remember(mediaId, uri);
}

export async function importMedia(mediaId: string, uri: string) {
  uris[mediaId] = uri;
  return uri;
}

export async function movementDataUrl(): Promise<string> {
  throw new Error('Sending a recording works in the phone app.');
}

export async function uploadVideo(): Promise<number> {
  throw new Error('Sending a recording works in the phone app.');
}

const pictures = new Map<string, string>();

export const pictureUri = (id: string) => pictures.get(id) ?? '';

export async function keepPicture(id: string, uri: string) {
  pictures.set(id, uri);
}

export function removePicture(id: string) {
  pictures.delete(id);
}

export const posterUri = pictureUri;
export const removePoster = removePicture;

/** The same cut the phones make in modules/film-video (CutOut.kt, CutOut.swift). */
export async function keepPoster(id: string, uri: string, ground: Ground) {
  const image = new Image();
  image.src = uri;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext('2d')!;
  context.drawImage(image, 0, 0);
  const picture = context.getImageData(0, 0, canvas.width, canvas.height);
  const { data, width } = picture;
  const excess = (i: number) => (ground === 'green' ? data[i + 1]! - Math.max(data[i]!, data[i + 2]!) : Math.min(data[i]!, data[i + 2]!) - data[i + 1]!);
  const corner = Math.min(excess((4 * width + 4) * 4), excess((4 * width + width - 5) * 4));
  if (corner < 70) return false;
  const low = corner * 0.15;
  const high = corner * 0.6;
  for (let i = 0; i < data.length; i += 4) {
    const over = excess(i);
    if (over <= low) continue;
    const solid = Math.max(0, 1 - (over - low) / (high - low));
    if (ground === 'green') data[i + 1]! -= over;
    else {
      data[i]! -= over;
      data[i + 2]! -= over;
    }
    data[i + 3] = Math.round(solid * 255);
  }
  context.putImageData(picture, 0, 0);
  pictures.set(id, canvas.toDataURL('image/png'));
  return true;
}
