import type { Tier, VideoModel } from '../api/schema.ts';

import { capableModels, defaultDuration, defaultModel, orderModels, pickRatio, pickResolution } from './generate.ts';
import type { Kind } from './library.ts';
import type { PlannedShot, Story, StoryPart } from './story.ts';

/**
 * The picture board: one still per shot, drawn before any video is paid
 * for, and the video each still becomes. Pure (board.test.ts).
 */

/* ---- what it will cost ------------------------------------------------------ */

/** Claude's bill for a two-minute story, rounded up, by the length of its answers. */
const WRITING_USD_PER_MINUTE = 0.08;
/** Seconds of film a planned shot covers on average, given the lengths the crew may use. */
const SECONDS_PER_SHOT = 7;
/** Long films are written and drawn a stretch at a time; this is about what one stretch holds. */
const SHOTS_AT_ONCE = 40;
/** The cast and places drawn first, and the poster. */
const OTHER_PICTURES = 5;

/** Roughly what seeing an idea as pictures costs, to the next ten cents. */
export function boardEstimate(minutes: number, pictureUsd: number) {
  const shots = Math.min(SHOTS_AT_ONCE, Math.ceil((minutes * 60) / SECONDS_PER_SHOT));
  const writing = (shots * SECONDS_PER_SHOT * WRITING_USD_PER_MINUTE) / 60;
  return Math.ceil((writing + (shots + OTHER_PICTURES) * pictureUsd) * 10) / 10;
}

/* ---- the words for a still ---------------------------------------------------- */

const sentence = (s: string) => (/[.!?…]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);

export type StillReference = { name: string; kind: Kind | 'before' };

/** One film frame: the picture its video starts from. */
export function stillPrompt(story: Story, { shot, scene }: Pick<PlannedShot, 'shot' | 'scene'>, pictures: readonly StillReference[]) {
  const people = story.characters.filter((c) => shot.character_ids.includes(c.id));
  const objects = story.objects.filter((o) => shot.object_ids.includes(o.id));
  const place = story.locations.find((l) => l.id === scene.location_id);
  const what = { person: '', place: 'the place, ', object: 'the object, ', before: '' };
  const listed = pictures.map((p, i) => `image ${i + 1} is ${p.kind === 'before' ? 'the frame just before this one in the film' : `${what[p.kind]}${p.name}`}`);
  return [
    'One frame from a live-action film, at the moment this shot begins:',
    shot.prompt,
    ...[...people, ...objects].filter((p) => p.description.trim()).map((p) => sentence(`${p.name}: ${p.description}`)),
    [place?.description, scene.setting].filter((s) => s?.trim()).map((s) => sentence(s!)).join(' '),
    story.look.trim() ? sentence(story.look) : '',
    ...(listed.length
      ? [
          `Reference images: ${listed.join('; ')}.`,
          'Keep every face, hairstyle, costume, place and object the same as in its image.' +
            (pictures.some((p) => p.kind === 'person') ? ' An image can show one person twice, close up and full length; they appear once here.' : '') +
            (pictures.some((p) => p.kind === 'before') ? ' From the frame before, keep the light, the weather and what people wear, and take the new framing from the words.' : ''),
        ]
      : []),
    'A single photographic frame. No text, captions, borders or split screen.',
  ]
    .filter(Boolean)
    .join('\n');
}

/** Enough to hold a scene together without the pictures arguing with each other. */
const STILL_PICTURES = 5;

/** The parts whose pictures go with a still: who is in it, then where, then what they hold. */
export const partsShown = (parts: readonly StoryPart[]) => parts.filter((p) => p.inShot).slice(0, STILL_PICTURES);

/* ---- the poster ------------------------------------------------------------------ */

/** The plain ground a poster figure is drawn on, so the phone can cut it out. */
export type Ground = 'green' | 'magenta';

/** Green, unless somebody wears it. */
export const groundFor = (looks: readonly string[]): Ground => (looks.some((l) => /green|emerald|olive|mint|teal|jade/i.test(l)) ? 'magenta' : 'green');

export function posterPrompt(story: Story, people: readonly { name: string; look: string }[], ground: Ground, pictures: number) {
  const hue = { green: 'pure green, #00FF00', magenta: 'pure magenta, #FF00FF' }[ground];
  return [
    `Cut-out art for a film poster: ${people.map((p) => p.name).join(' and ')}${people.length > 1 ? ' side by side, close together, overlapping' : ''}, from the chest up, large, filling the width and reaching the bottom edge.`,
    ...people.filter((p) => p.look.trim()).map((p) => sentence(`${p.name}: ${p.look}`)),
    `The film: ${sentence(story.scenes[0]?.summary ?? story.title)} Their faces show what is at stake.`,
    ...(pictures ? [`Reference images: ${people.slice(0, pictures).map((p, i) => `image ${i + 1} is ${p.name}`).join('; ')}. Keep each face, hairstyle and costume the same. An image can show one person twice; draw them once.`] : []),
    `Photographic, with strong directional light. Behind them is one perfectly flat, even field of ${hue}, right up to a crisp outline: no gradient, shadow, glow, smoke or scenery, and none of that colour on the people.`,
    'No text.',
  ].join('\n');
}

/* ---- from still to video ----------------------------------------------------------- */

export type ShotChoice = { model: string; duration_s: number; aspect_ratio: string; resolution: string; audio: boolean };

/** How a still is made into a video: the director's usual model where it can start on a picture, else the nearest that can. */
export function choiceFor(models: readonly VideoModel[], tier: Tier | undefined, tiers: readonly Tier[], planned: PlannedShot, ratio: string): ShotChoice | null {
  const able = capableModels(models, 'after').filter((m) => m.frame_positions.includes('first_frame') && pickRatio(m, ratio));
  const model = defaultModel(orderModels(able, [tier?.model, ...tiers.map((t) => t.model)]), tier?.model);
  if (!model) return null;
  return {
    model: model.id,
    duration_s: defaultDuration(model, planned.shot.seconds),
    aspect_ratio: ratio,
    resolution: pickResolution(model, tier?.resolution),
    audio: model.audio_always || (model.audio && (tier?.audio || Boolean(planned.shot.line))),
  };
}

