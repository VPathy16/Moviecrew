import * as Crypto from 'expo-crypto';
import * as ImagePicker from 'expo-image-picker';
import { Image } from 'react-native';

import { MOTION_MAX, MOTION_MIN, nearestRatio } from '@/lib/motion';
import { toFrames } from '@/lib/timeline';
import { videoLink } from '@/providers/openrouter';
import { changeSetup, MOVEMENT_RATE, setupOf, useMotion } from '@/state/motion';

import { listJobs } from './jobs';
import { openRouterKey } from './keys';
import { grabFrame, importVideo, probeDuration, removeMedia } from './media';
import { pick, type From } from './pick';

/** Bringing movements into the app from the camera and gallery. */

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

/** A web address for a shot made in this film, while OpenRouter still holds it; null after that. */
export async function shotLink(film: string, mediaId: string) {
  const job = (await listJobs(film)).find((j) => j.id === mediaId);
  return job?.job_id ? videoLink(openRouterKey(), job.job_id) : null;
}

