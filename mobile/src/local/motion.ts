import * as Crypto from 'expo-crypto';
import * as ImagePicker from 'expo-image-picker';
import { Image } from 'react-native';

import { MOTION_MAX, MOTION_MIN, nearestRatio } from '@/lib/motion';
import { toFrames } from '@/lib/timeline';
import { videoLink } from '@/providers/openrouter';
import { addPerformer, changeSetup, forgetPerformer, MOVEMENT_RATE, setupOf, useMotion } from '@/state/motion';

import { listJobs } from './jobs';
import { openRouterKey } from './keys';
import { grabFrame, importVideo, keepPerson, probeDuration, removeMedia, removePerson } from './media';

/** Bringing movements and performers into the app from the camera and gallery. */

export type From = 'camera' | 'gallery';

async function pick(from: From, options: ImagePicker.ImagePickerOptions) {
  if (from === 'camera' && !(await ImagePicker.requestCameraPermissionsAsync()).granted) {
    throw new Error('Allow the camera for MovieCrew in your phone’s settings, then try again.');
  }
  const open = from === 'camera' ? ImagePicker.launchCameraAsync : ImagePicker.launchImageLibraryAsync;
  const result = await open(options).catch(() => {
    throw new Error(from === 'camera' ? 'Your camera didn’t open. Record it in your camera app, then choose it from the gallery.' : 'Your gallery didn’t open. Try again.');
  });
  return result.canceled ? null : (result.assets[0] ?? null);
}

const pictureSize = (uri: string) =>
  new Promise<{ width: number; height: number }>((resolve, reject) => Image.getSize(uri, (width, height) => resolve({ width, height }), reject));

/** Film or choose the movement. False when the person backs out. */
export async function bringMovement(film: string, from: From) {
  const asset = await pick(from, { mediaTypes: ['videos'], videoMaxDuration: MOTION_MAX, cameraType: ImagePicker.CameraType.back });
  if (!asset) return false;
  await adoptMovement(film, asset.uri);
  return true;
}

async function adoptMovement(film: string, uri: string) {
  const media_id = `motion-${Crypto.randomUUID()}`;
  const local = await importVideo(media_id, uri);
  try {
    const seconds = await probeDuration(local);
    if (!seconds) throw new Error('This video couldn’t be read. Try another one.');
    if (seconds < MOTION_MIN - 0.5) throw new Error(`That was ${seconds.toFixed(1)} seconds. A movement needs at least ${MOTION_MIN}.`);
    // A still is already turned the right way up, unlike the sizes stored in a phone's video.
    const { width, height } = await pictureSize(await grabFrame(local, 0, 0.5, 240));
    const old = setupOf(useMotion.getState(), film).movement;
    const kept = { start: 0, end: Math.min(toFrames(seconds, MOVEMENT_RATE), toFrames(MOTION_MAX, MOVEMENT_RATE)) };
    changeSetup(film, { movement: { kind: 'video', media_id, seconds, ratio: nearestRatio(width, height), kept } });
    if (old?.kind === 'video') removeMedia(old.media_id);
  } catch (e) {
    removeMedia(media_id);
    throw e;
  }
}

/** Android can close the app while its camera is open; the video waits here for the next start. */
export async function rescueMovement(film: string) {
  const result = await ImagePicker.getPendingResultAsync().catch(() => null);
  const asset = result && 'assets' in result ? result.assets?.[0] : null;
  if (asset?.type === 'video') await adoptMovement(film, asset.uri);
}

/** Photograph or choose who performs it. */
export async function bringPerformer(film: string, from: From) {
  const asset = await pick(from, { mediaTypes: ['images'], quality: 1 });
  if (!asset) return;
  const id = Crypto.randomUUID();
  await keepPerson(id, asset.uri);
  addPerformer({ id, created: Date.now() });
  changeSetup(film, { performer: id });
}

export function removePerformer(id: string) {
  forgetPerformer(id);
  removePerson(id);
}

/** A web address for a shot made in this film, while OpenRouter still holds it; null after that. */
export async function shotLink(film: string, mediaId: string) {
  const job = (await listJobs(film)).find((j) => j.id === mediaId);
  return job?.job_id ? videoLink(openRouterKey(), job.job_id) : null;
}

