import * as Crypto from 'expo-crypto';
import { Image } from 'react-native';

import { nearestRatio } from '@/lib/motion';
import { canvasResolution, newClip, placementCommands } from '@/lib/sequence';
import { toFrames } from '@/lib/timeline';

import { commit, getTimeline } from './films';
import { grabFrame, importVideo, probeDuration, removeMedia } from './media';
import { pick, type From } from './pick';

/** Videos the person already has, brought in from the camera or gallery. */

/** Ids of their own videos start with this, unlike those of generated ones. */
const OWN = 'own-';
export const isOwnVideo = (mediaId: string) => mediaId.startsWith(OWN);

export const pictureSize = (uri: string) => new Promise<{ width: number; height: number }>((resolve, reject) => Image.getSize(uri, (width, height) => resolve({ width, height }), reject));

/** What a video on the phone is: its length and the size it plays at. */
export async function measure(uri: string) {
  const seconds = await probeDuration(uri);
  if (!seconds) throw new Error('This video couldn’t be read. Try another one.');
  // A still is already turned the right way up, unlike the sizes stored in a phone's video.
  return { seconds, ...(await pictureSize(await grabFrame(uri, 0, 0.5))) };
}

/** Puts a video on the timeline after a clip, or at the end. The first one gives the film its shape. Answers with its clip's id, or null when the person backs out. */
export async function bringVideo(film: string, from: From, after?: string) {
  const asset = await pick(from, { mediaTypes: ['videos'] });
  if (!asset) return null;
  const media_id = `${OWN}${Crypto.randomUUID()}`;
  try {
    const { seconds, width, height } = await measure(await importVideo(media_id, asset.uri));
    const { sequence } = await getTimeline(film);
    const frames = Math.max(1, toFrames(seconds, sequence.rate));
    const clip = newClip(`clip-${media_id}`, media_id, 0, frames);
    const at = sequence.primary.findIndex((c) => c.id === after);
    const commands = sequence.primary.length
      ? [{ op: 'insert_clip' as const, clip, index: at < 0 ? sequence.primary.length : at + 1 }]
      : placementCommands(sequence, { mode: 'append', clip_id: '' }, clip, { aspect_ratio: nearestRatio(width, height), resolution: canvasResolution(`${Math.min(width, height)}p`) });
    await commit(film, null, commands, 'Add your video', { [media_id]: { frames, duration_s: seconds } });
    return clip.id;
  } catch (e) {
    removeMedia(media_id);
    throw e;
  }
}
