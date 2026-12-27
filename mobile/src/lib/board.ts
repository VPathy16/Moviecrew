import type { Tier, VideoModel } from '../api/schema.ts';

import { capableModels, defaultDuration, defaultModel, durationsFor, orderModels, pickRatio, pickResolution } from './generate.ts';
import { takesReferences, type Kind } from './library.ts';
import { looksOf, sentence, type PlannedShot, type Story, type StoryPart } from './story.ts';

/**
 * The picture board: one storyboard sheet per shot, drawn before any video
 * is paid for, and the video each sheet becomes. Pure (board.test.ts).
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
export function boardEstimate(minutes: number, pictureUsd: number, sheetUsd = pictureUsd) {
  const shots = Math.min(SHOTS_AT_ONCE, Math.ceil((minutes * 60) / SECONDS_PER_SHOT));
  const writing = (shots * SECONDS_PER_SHOT * WRITING_USD_PER_MINUTE) / 60;
  return Math.ceil((writing + shots * sheetUsd + OTHER_PICTURES * pictureUsd) * 10) / 10;
}

/* ---- the words for a still ---------------------------------------------------- */

/** `ref` is the part of the story it shows. */
export type StillReference = { ref?: string; name: string; kind: Kind | 'before' };

/** One film frame: the picture its video starts from. Where people stand and how they are lit is settled here, so it comes first. */
export function stillPrompt(story: Story, planned: Pick<PlannedShot, 'shot' | 'scene'>, pictures: readonly StillReference[]) {
  const { shot } = planned;
  const what = { person: '', place: 'the place, ', object: 'the object, ', before: '' };
  const listed = pictures.map((p, i) => `image ${i + 1} is ${p.kind === 'before' ? 'the frame just before this one in the film' : `${what[p.kind]}${p.name}`}`);
  return [
    'One frame from a live-action film.',
    shot.framing.trim() ? sentence(`Framing: ${shot.framing}`) : '',
    shot.staging.trim() ? sentence(`Positions: ${shot.staging}`) : '',
    shot.light.trim() ? sentence(`Light: ${shot.light}`) : '',
    sentence(`The moment just as this begins: ${shot.prompt}`),
    ...looksOf(story, planned, pictures.flatMap((p) => p.ref ?? [])),
    story.look.trim() ? sentence(story.look) : '',
    ...(listed.length
      ? [
          `Reference images: ${listed.join('; ')}.`,
          'Keep every face, hairstyle, costume, place and object the same as in its image.' +
            (pictures.some((p) => p.kind === 'person') ? ' An image can be a sheet showing one person several times; they appear once here, in the pose and light described above.' : '') +
            (pictures.some((p) => p.kind === 'before') ? ' From the frame before, keep the light, the weather, what people wear and which side of the place they are on. Take the framing and positions from the words, not from it.' : ''),
        ]
      : []),
    'A single photographic frame. No text, captions, borders or split screen.',
  ]
    .filter(Boolean)
    .join('\n');
}

/* ---- the storyboard sheet ------------------------------------------------------ */

/**
 * A shot's storyboard is one picture: the whole take as a grid of numbered,
 * timed panels, like a storyboard artist's sheet. A video model that takes
 * pictures follows it panel by panel, so where people stand, how they move
 * and where the light falls are settled before any video is paid for.
 */
export type SheetLayout = {
  panels: number;
  columns: number;
  rows: number;
  /** The sheet's own shape, one the picture model draws. */
  ratio: string;
  /** Each panel's shape: the film's. */
  panel: string;
  /** When each panel happens, in seconds from the start of the take. */
  times: number[];
};

/** Shapes the picture model draws (OpenRouter's /images/models, Nano Banana 3), leaving out the strips. */
const SHEET_RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];
/** The label strip under each panel, as a share of the panel's height. */
const LABEL_BAND = 0.25;

const shapeOf = (ratio: string) => {
  const [w = 16, h = 9] = ratio.split(':').map(Number);
  return w / h;
};

/** About two panels for every three seconds of a short take, more for a long one: enough to pin the movement down, few enough to read. */
export function panelsFor(seconds: number) {
  if (seconds <= 4) return 6;
  if (seconds <= 6) return 8;
  if (seconds <= 8) return 9;
  if (seconds <= 10) return 12;
  return 16;
}

/** The grid for a take of this length in this film shape: the arrangement closest to square, as in a printed sheet. */
export function sheetLayout(seconds: number, filmRatio: string): SheetLayout {
  const panels = panelsFor(seconds);
  const panel = shapeOf(filmRatio);
  const shape = (columns: number) => (columns * panel) / ((panels / columns) * (1 + LABEL_BAND));
  const columns = [2, 3, 4, 5, 6, 8]
    .filter((c) => panels % c === 0)
    .reduce((best, c) => (Math.abs(Math.log(shape(c))) < Math.abs(Math.log(shape(best))) ? c : best));
  const wanted = shape(columns);
  const ratio = SHEET_RATIOS.reduce((best, r) => (Math.abs(Math.log(shapeOf(r) / wanted)) < Math.abs(Math.log(shapeOf(best) / wanted)) ? r : best));
  const times = Array.from({ length: panels }, (_, i) => Math.round(((i * seconds) / panels) * 10) / 10);
  return { panels, columns, rows: panels / columns, ratio, panel: filmRatio, times };
}

const stamp = (s: number) => `${s.toFixed(1)}s`;
const two = (n: number) => String(n).padStart(2, '0');

/** One storyboard sheet for one shot. `before` among the pictures is the sheet of the shot just before. */
export function sheetPrompt(story: Story, planned: Pick<PlannedShot, 'shot' | 'scene'>, pictures: readonly StillReference[], layout: SheetLayout) {
  const { shot } = planned;
  const what = { person: '', place: 'the place, ', object: 'the object, ' };
  const listed = pictures.map((p, i) => `image ${i + 1} is ${p.kind === 'before' ? 'the storyboard of the shot just before this one' : `${what[p.kind]}${p.name}`}`);
  const last = layout.times.length;
  return [
    `A film storyboard sheet: one continuous ${shot.seconds}-second take shown as ${layout.panels} panels, ${layout.rows} rows of ${layout.columns}, read left to right, top to bottom.`,
    `Every panel is a ${layout.panel} live-action film frame from the same take, photographic, with thin black gutters between panels.`,
    `Under each panel, a small white label on black with its number, its time and a few words of what changes: "01 ${stamp(layout.times[0] ?? 0)}", "02 ${stamp(layout.times[1] ?? 0)}" and so on to "${two(last)} ${stamp(layout.times[last - 1] ?? 0)}".`,
    shot.framing.trim() ? sentence(`Framing: ${shot.framing}`) : '',
    shot.staging.trim() ? sentence(`Where everyone is at the start: ${shot.staging}`) : '',
    shot.light.trim() ? sentence(`Light: ${shot.light}`) : '',
    sentence(`What happens, from panel 1 to panel ${last}: ${shot.prompt}`),
    shot.camera.trim() ? sentence(`The camera: ${shot.camera}. Show its movement from panel to panel`) : 'The camera holds still.',
    shot.ending.trim() ? sentence(`The last panel: ${shot.ending}`) : '',
    ...looksOf(story, planned, pictures.flatMap((p) => p.ref ?? [])),
    story.look.trim() ? sentence(story.look) : '',
    ...(listed.length
      ? [
          `Reference images: ${listed.join('; ')}.`,
          'Keep every face, hairstyle, costume, place and object the same as in its image.' +
            (pictures.some((p) => p.kind === 'person') ? ' An image can be a sheet showing one person several times; they appear once in each panel.' : '') +
            (pictures.some((p) => p.kind === 'before') ? ' From the storyboard before, keep the light, the weather, what people wear and which side of the place they are on; its last panel leads into panel 1 here.' : ''),
        ]
      : []),
    'The same people, clothes, place and light in every panel. Only positions, action and camera change, a little from each panel to the next, as in one unbroken take: no cuts, no jumps to another place.',
    'No title, logo or other text besides the panel labels.',
  ]
    .filter(Boolean)
    .join('\n');
}

const SHEET_OPENS = 'Image 1 is the storyboard of this shot.';
const SHEET_LABELS = 'The panel labels, numbers and black borders are not part of the film.';

/** The shot's own words, out of a prompt that went with a sheet: the rest names a length and pictures that the next take may not have. */
export function shotWords(prompt: string) {
  if (!prompt.startsWith(SHEET_OPENS)) return prompt;
  const lines = prompt.split('\n').filter((line) => !line.startsWith(SHEET_OPENS) && line !== SHEET_LABELS && !/^Images 2( to \d+)?: image 2 is /.test(line));
  return lines.join('\n');
}

/** What goes with a sheet to the video model: follow the panels, then the shot's own few lines. Cast pictures, when sent, come after the sheet. */
export function sheetVideoPrompt(words: string, layout: SheetLayout, seconds: number, cast: readonly { name: string }[] = []) {
  return [
    `${SHEET_OPENS} Film it as one continuous ${seconds}-second take that moves through its ${layout.panels} panels in order, each at the time under it, with the same framing, positions, movement and light.`,
    SHEET_LABELS,
    words,
    ...(cast.length ? [`Images ${cast.length > 1 ? `2 to ${cast.length + 1}` : '2'}: ${cast.map((c, i) => `image ${i + 2} is ${c.name.trim() || 'a person in it'}`).join('; ')}. Keep each face, hair and clothes the same as in its image.`] : []),
  ]
    .filter(Boolean)
    .join('\n');
}

/** For a model that must start on a frame: panel 1 of the sheet, redrawn as a full frame. */
export function openingFromSheetPrompt() {
  return [
    'The reference image is a film storyboard sheet: a grid of numbered panels from one take.',
    'Draw panel 1 alone, the top-left one, as a single full live-action film frame: the same people, faces, clothes, positions, framing and light, photographic and sharp.',
    'No labels, numbers, borders, text or other panels.',
  ].join('\n');
}

/** Cast pictures that go with a sheet: only people, for their faces, and few, so the sheet leads. */
export const SHEET_CAST = 3;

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
    ...(pictures ? [`Reference images: ${people.slice(0, pictures).map((p, i) => `image ${i + 1} is ${p.name}`).join('; ')}. Keep each face, hairstyle and costume the same. An image can be a sheet showing one person several times; draw them once.`] : []),
    `Photographic, with strong directional light. Behind them is one perfectly flat, even field of ${hue}, right up to a crisp outline: no gradient, shadow, glow, smoke or scenery, and none of that colour on the people.`,
    'No text.',
  ].join('\n');
}

/* ---- from still to video ----------------------------------------------------------- */

export type ShotChoice = { model: string; duration_s: number; aspect_ratio: string; resolution: string; audio: boolean };

/** What the person has already settled for the film or this shot. */
export type Settled = { model?: string; resolution?: string; seconds?: number; audio?: boolean };

/**
 * How a planned shot is made into a video. With only a still, the model must
 * start on a frame. With a sheet, a model that takes pictures follows it, and
 * the director's model is passed over for one that does, unless the person
 * picked it; a model that can only start on a frame gets the sheet's first
 * panel drawn as one.
 */
export function choiceFor(models: readonly VideoModel[], tier: Tier | undefined, tiers: readonly Tier[], planned: PlannedShot, ratio: string, settled: Settled = {}): ShotChoice | null {
  const sheet = Boolean(planned.shot.sheet);
  const able = capableModels(models, 'after').filter((m) => (m.frame_positions.includes('first_frame') || (sheet && takesReferences(m))) && pickRatio(m, ratio));
  const ordered = orderModels(able, [tier?.model, ...tiers.map((t) => t.model)]);
  const following = sheet ? ordered.filter(takesReferences) : [];
  const model = able.find((m) => m.id === settled.model) ?? (following.length ? following[0] : defaultModel(ordered, tier?.model));
  if (!model) return null;
  return {
    model: model.id,
    duration_s: settled.seconds !== undefined && durationsFor(model).includes(settled.seconds) ? settled.seconds : defaultDuration(model, planned.shot.seconds),
    aspect_ratio: ratio,
    resolution: settled.resolution && model.resolutions.includes(settled.resolution) ? settled.resolution : pickResolution(model, tier?.resolution),
    audio: model.audio_always || (model.audio && (settled.audio ?? (tier?.audio || Boolean(planned.shot.line)))),
  };
}
