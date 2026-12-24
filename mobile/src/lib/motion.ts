import type { VideoModel } from '../api/schema.ts';

import { exportSize } from './exportPlan.ts';

/**
 * Copying a movement: a video shows the movement, a picture shows who
 * performs it, and a model makes the performer do it. Pure
 * (motion.test.ts). The wording comes from the studio's Copy motion
 * (moviecrew/portal/film_workflow.py), where it followed a backflip frame
 * for frame.
 */

/** Shortest and longest movement, in seconds: what every offered model can take. */
export const MOTION_MIN = 3;
export const MOTION_MAX = 15;

/** Best first: Wan followed a walk that HappyWan turned around. The first four need the video at a web address; OpenRouter's docs name the Gemini ones as the only models that take it inside the request. */
const FROM_ADDRESS = ['alibaba/wan-3.0', 'alibaba/happywan', 'alibaba/wan-3.0-prime', 'alibaba/happywan-prime'];
const INLINE = ['google/gemini-omni-1.2-flash', 'google/gemini-omni-1.1-flash'];

/** Models that can copy a movement of this length. `hosted`: the video has a web address, or storage that can give it one. */
export function motionModels(models: readonly VideoModel[], { hosted, seconds }: { hosted: boolean; seconds: number }) {
  return (hosted ? [...FROM_ADDRESS, ...INLINE] : INLINE)
    .map((id) => models.find((m) => m.id === id))
    .filter((m): m is VideoModel => m !== undefined && motionSeconds(m, seconds) !== null);
}

/** Models that replaced a person in a real test, or are its larger sibling. Both need the shot at a web address. */
const SWAP = ['alibaba/happywan', 'alibaba/happywan-prime'];

export const swapModels = (models: readonly VideoModel[]) => SWAP.map((id) => models.find((m) => m.id === id)).filter((m): m is VideoModel => m !== undefined);

export function swapPrompt(who: string) {
  return (
    `Replace ${who.trim().replace(/[.\s]+$/, '') || 'the person'} with the person in the reference image: same face, hair and clothes as the reference. ` +
    'Keep the movement, timing, pose, the camera move, the place, the lighting and everyone else exactly as they are.'
  );
}

/** Models that take a recording inside the request; the rest fetch it from an address. */
export const takesInline = (model: string) => INLINE.includes(model);

/** The new shot runs as long as the movement, in whole seconds; null when the model can't. */
export function motionSeconds(model: VideoModel, seconds: number) {
  const wanted = Math.round(seconds);
  return model.durations.includes(wanted) ? wanted : null;
}

const COPY =
  'Copy the reference video exactly: the same actions with the same timing, the same direction of movement and the same positions ' +
  'in the frame, and the same camera angle, framing and camera movement. Replace the person in the reference video with the ' +
  'character from the reference image, keeping their face, hair, build and clothes.';

export function motionPrompt(words: string) {
  const own = words.trim();
  return own ? `${/[.!?…]$/.test(own) ? own : `${own}.`} ${COPY}` : COPY;
}

const RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4'];

/** The common shape closest to a video's own. */
export function nearestRatio(width: number, height: number) {
  const of = (r: string) => {
    const [w = 1, h = 1] = r.split(':').map(Number);
    return Math.abs(Math.log(w / h / (width / height)));
  };
  return RATIOS.reduce((best, r) => (of(r) < of(best) ? r : best));
}

/** Small enough to send, sharp enough to follow. */
export const motionFrame = (ratio: string) => ({ ...exportSize(ratio, '720p'), videoBitrate: 3_000_000 });
