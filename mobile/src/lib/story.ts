import { z } from 'zod';

import type { Given } from './library.ts';
import type { Placement } from './sequence.ts';

/**
 * The film's story: cast, places, scenes and shots, as Claude writes them
 * and the person edits them. Pure (story.test.ts): the shapes, the words
 * sent to Claude, and the questions the timeline asks of the plan. The
 * writing rules come from the studio's crew (moviecrew/agents.py).
 */

/* ---- what Claude returns ------------------------------------------------- */

// Plain types only: the API refuses schemas with length or range limits.
const person = z.object({ id: z.string(), name: z.string(), description: z.string() });

export const outlineSchema = z.object({
  title: z.string(),
  look: z.string(),
  characters: z.array(person),
  locations: z.array(person),
  objects: z.array(person),
  scenes: z.array(
    z.object({
      title: z.string(),
      summary: z.string(),
      setting: z.string(),
      location_id: z.string(),
      character_ids: z.array(z.string()),
      seconds: z.number(),
    }),
  ),
});

export const shotListSchema = z.object({
  shots: z.array(
    z.object({
      summary: z.string(),
      framing: z.string(),
      staging: z.string(),
      prompt: z.string(),
      camera: z.string(),
      light: z.string(),
      character_ids: z.array(z.string()),
      object_ids: z.array(z.string()),
      seconds: z.number(),
      line: z.string(),
      speaker_id: z.string(),
      sound: z.string(),
      continues: z.boolean(),
      ending: z.string(),
    }),
  ),
});

export type Outline = z.infer<typeof outlineSchema>;
export type ShotList = z.infer<typeof shotListSchema>;

/** The schema as the API takes it. */
export function jsonSchema(schema: z.ZodType) {
  const { $schema: _dialect, ...rest } = z.toJSONSchema(schema);
  return rest;
}

/* ---- what the film keeps --------------------------------------------------- */

/**
 * `sheet` is the shot's storyboard: one picture holding its whole take as a
 * run of numbered, timed panels, which the video model follows. `still` is
 * a single frame its video starts on: drawn by older versions in place of a
 * sheet, or from the sheet's first panel for a model that can only start on
 * a frame.
 */
export type Shot = ShotList['shots'][number] & { id: string; still?: string; sheet?: string };

/** The picture the board shows for a shot, once one is drawn. */
export const boardPicture = (shot: Pick<Shot, 'still' | 'sheet'>) => shot.sheet ?? shot.still;
/** `shots` is null until the scene has been written. */
export type Scene = Outline['scenes'][number] & { id: string; shots: Shot[] | null };
export type Story = Omit<Outline, 'scenes'> & { scenes: Scene[]; cost_usd: number };

export type FilmBrief = {
  logline: string;
  language: string;
  minutes: number;
  aspect_ratio: string;
  genre: { label: string; writer: string };
  format: { id: string; label: string; tagline: string };
  director: { label: string; look: string; pacing: string };
  /** People, places and objects from the library that play in this film. */
  cast: readonly Given[];
};

const SILENT = 'No dialogue';

/** Shortest and longest shot, in seconds. Vertical microdramas cut faster. */
export const shotRange = (format: string): [number, number] => (format === 'microdrama' ? [3, 8] : [4, 12]);

/* ---- the words sent to Claude ---------------------------------------------- */

const OUTLINE_SYSTEM = `You are the writers' room of a film studio. You turn one idea into a film that will be made shot by shot with AI video.

Write what a camera can see and hear.
- summary: the scene's physical events in order, who does what to whom or with what, ending on what has changed. Never only a feeling or a theme.
- setting: time of day, weather and light.
- Every scene changes the situation, and follows from the one before. Do not repeat an action in two scenes.
- characters: everyone who appears on screen. description is what they look like, exact enough that two artists would draw the same person: age, build, face, hair, clothes and their colours, anything they always carry. Appearance only.
- locations: description is what the place looks like, its layout, materials and light sources. Reuse a location when the story returns to it.
- objects: only things the story turns on and returns to, such as a locket or a car, described as exactly as the characters. Usually none to three.
- look: one or two sentences on the film's image, from the director's style: colour, contrast, lens and texture.
- title: short and particular to this story.
- seconds: how long the scene runs on screen. Together the scenes add up to the film's length.
- ids are short lowercase words, such as "meera" or "tea_stall". Scenes refer to characters and locations by these ids.
- When some characters, locations or objects are already cast, list them first with exactly the ids and names given, build the story around them, and copy their descriptions. Where one has no description, leave its description empty: its look comes from a photo you can't see, so don't guess it.

Keep the cast and the number of places small enough for the length. Do not put real people, or characters from existing films, into the story.`;

const SHOTS_SYSTEM = `You are the director and cinematographer of a film made with AI video. You are given the whole story and one scene, and you break that scene into shots.

How the shots are made: each is one video of a few seconds, made on its own from your words. A shot either continues from the last picture of the shot before it (continues true), so the same people and place carry on in unbroken motion, or it starts from a new picture (continues false), which is a cut.
- Set continues to true when the shot can plausibly begin on the exact last picture of the previous one. Set it to false for a new place, a jump in time, or a framing the camera could not have moved to. A scene's first shot is nearly always false.
- A shot is one stretch of coverage, not one gesture. Several small linked movements belong in one shot. Cut only for a reason: a reveal, a reaction, a new viewpoint, a jump in place or time.
- Vary the lengths to suit what happens, in whole seconds within the range given. Together the shots run about as long as the scene.

For each shot:
- summary: under 12 words, for a list. What happens.
- framing: the shot size and the camera's height and angle, under 12 words. "Medium close-up at eye level, over Ravi's shoulder."
- staging: where everyone is when the shot begins, under 35 words. For each person: left, centre or right of the picture, near or far from the camera, what they stand by, and which way they face or look. Then the one thing in the place that anchors the picture.
- prompt: the action, 15 to 35 words, in English for the video model. One main action with a start and an end, in the order it happens. Plain verbs and visible movements only.
- camera: one movement, or "holds still", under 12 words. "Slow push in towards Meera's hands."
- light: under 20 words. Where the main light comes from and which side it falls on, its colour, and what stays dark. "One warm bulb above left; the right side of each face falls into shadow, blue rain light behind."
- character_ids: only those visible in this shot. object_ids: the listed objects visible in it.
- line: the exact words spoken aloud in this shot, short enough to say within it, in the film's language and its own script. Empty when nobody speaks. speaker_id is who says it, or empty.
- sound: the sounds heard in the place, in a few words.
- ending: where the people and things are, and what they are doing, in the last picture.

How to write them: a short clear instruction makes a better shot than a rich one, because the model drops or muddles what it can't fit. Say each thing once, in the field it belongs to. Name characters by name. Leave out faces, clothes, the look of the listed objects, the film's overall look, moods, metaphors and words like "cinematic": what is needed is added for you. Do not mention other shots, and put no spoken words anywhere but in line.

How to stage them:
- Put people at different distances from the camera, and give them something to do with the place. Do not line them up facing the camera.
- Two people talking stay on their own sides of the picture for the whole scene, and look across it at each other.
- Leave room on the side a person looks or moves towards.
- Light comes from things in the place, such as a window, a lamp or a fire, and stays on the same side while the scene stays there. Light people from the side or behind rather than from the camera.
- When a shot continues, its staging is where the last one ended.

People, props and light carry over from one shot to the next unless something on screen changes them.`;

const spoken = (language: string) => (language === SILENT ? 'There is no dialogue in this film. Nobody speaks.' : `Dialogue is in ${language}.`);

const LISTED = { person: 'characters', place: 'locations', object: 'objects' };

const castLines = (cast: readonly Given[]) =>
  cast.length ? ['Already cast:', ...cast.map((c) => `- in ${LISTED[c.kind]}: ${c.ref}: ${c.name || 'No name yet, choose one'}. ${c.look || 'No description.'}`)] : [];

export function outlineRequest(film: FilmBrief) {
  const user = [
    `The idea: ${film.logline}`,
    `Length: ${film.minutes} ${film.minutes === 1 ? 'minute' : 'minutes'} (${film.minutes * 60} seconds).`,
    `Format: ${film.format.label}, ${film.aspect_ratio}. ${film.format.tagline}.`,
    ...(film.format.id === 'microdrama' ? ['Open on a hook in the first three seconds and end on a cliffhanger.'] : []),
    `Genre: ${film.genre.label}. ${film.genre.writer}`,
    `Director's style: ${film.director.label}. ${film.director.look} ${film.director.pacing}`,
    spoken(film.language),
    ...castLines(film.cast),
  ].join('\n');
  return { system: OUTLINE_SYSTEM, user, schema: jsonSchema(outlineSchema) };
}

export function shotsRequest(film: FilmBrief, plain: Story, sceneId: string) {
  const story = dressed(plain, film.cast);
  const index = story.scenes.findIndex((s) => s.id === sceneId);
  const scene = story.scenes[index]!;
  const before = story.scenes[index - 1]?.shots?.at(-1);
  const [min, max] = shotRange(film.format.id);
  const user = [
    `Film: ${story.title}. ${film.genre.label}, ${film.format.label.toLowerCase()}, ${film.aspect_ratio}.`,
    `Director's style: ${film.director.label}. ${film.director.look} ${film.director.pacing}`,
    spoken(film.language),
    `Characters:\n${story.characters.map((c) => `- ${c.id}: ${c.name}. ${c.description}`).join('\n') || '- none'}`,
    `Locations:\n${story.locations.map((l) => `- ${l.id}: ${l.name}. ${l.description}`).join('\n') || '- none'}`,
    ...(story.objects.length ? [`Objects:\n${story.objects.map((o) => `- ${o.id}: ${o.name}. ${o.description}`).join('\n')}`] : []),
    `The whole story:\n${story.scenes.map((s, i) => `${i + 1}. ${s.title}: ${s.summary}`).join('\n')}`,
    `Break down scene ${index + 1}, "${scene.title}".\nPlace: ${scene.location_id}. ${scene.setting}\n${scene.summary}`,
    ...(before ? [`The scene before it ended with: ${before.ending}`] : []),
    `The scene runs about ${Math.round(scene.seconds)} seconds. Each shot is ${min} to ${max} seconds.`,
  ].join('\n\n');
  return { system: SHOTS_SYSTEM, user, schema: jsonSchema(shotListSchema) };
}

/* ---- keeping what came back -------------------------------------------------- */

const tidy = (s: string) => s.trim();

export function storyFrom(outline: Outline, newId: () => string, cost_usd: number): Story {
  const people = new Set(outline.characters.map((c) => c.id));
  const scenes = outline.scenes.filter((s) => s.summary.trim());
  if (!scenes.length) throw new Error('Claude sent back a story with no scenes. Try again.');
  return {
    ...outline,
    title: tidy(outline.title),
    scenes: scenes.map((s) => ({
      ...s,
      id: newId(),
      seconds: Math.max(3, Math.round(s.seconds) || 3),
      character_ids: s.character_ids.filter((c) => people.has(c)),
      shots: null,
    })),
    cost_usd,
  };
}

export function withShots(story: Story, sceneId: string, list: ShotList, format: string, newId: () => string, cost_usd: number): Story {
  const people = new Set(story.characters.map((c) => c.id));
  const objects = new Set(story.objects.map((o) => o.id));
  const [min, max] = shotRange(format);
  const shots = list.shots
    .filter((s) => s.prompt.trim())
    .map((s) => ({
      ...s,
      id: newId(),
      framing: tidy(s.framing),
      staging: tidy(s.staging),
      prompt: tidy(s.prompt),
      camera: tidy(s.camera),
      light: tidy(s.light),
      line: tidy(s.line),
      seconds: Math.min(max, Math.max(min, Math.round(s.seconds) || min)),
      character_ids: s.character_ids.filter((c) => people.has(c)),
      object_ids: s.object_ids.filter((o) => objects.has(o)),
    }));
  if (!shots.length) throw new Error('Claude sent back a scene with no shots. Try again.');
  return { ...story, scenes: story.scenes.map((s) => (s.id === sceneId ? { ...s, shots } : s)), cost_usd: story.cost_usd + cost_usd };
}

/** Stories written before app 1.5 have no objects, and before 1.7 a shot's words were all in its prompt. */
export function upToDate(story: Story): Story {
  const blank = { object_ids: [], framing: '', staging: '', camera: '', light: '' };
  return { ...story, objects: story.objects ?? [], scenes: story.scenes.map((s) => ({ ...s, shots: s.shots?.map((x) => ({ ...blank, ...x })) ?? null })) };
}

/** The story with its cast parts looking as the library says, not as Claude imagined them. */
export function dressed(story: Story, cast: readonly Given[]): Story {
  const wear = <T extends { id: string; description: string }>(parts: readonly T[]) =>
    parts.map((p) => {
      const given = cast.find((c) => c.ref === p.id);
      return given ? { ...p, description: given.look } : p;
    });
  return { ...story, characters: wear(story.characters), locations: wear(story.locations), objects: wear(story.objects) };
}

/** What the person can change about a planned shot. */
export type ShotPatch = Partial<Pick<Shot, 'framing' | 'staging' | 'prompt' | 'camera' | 'light' | 'line' | 'still' | 'sheet'>>;

export function withShot(story: Story, shotId: string, patch: ShotPatch): Story {
  return {
    ...story,
    scenes: story.scenes.map((s) => ({ ...s, shots: s.shots?.map((x) => (x.id === shotId ? { ...x, ...patch } : x)) ?? null })),
  };
}

/* ---- questions the timeline asks ---------------------------------------------- */

export type PlannedShot = { shot: Shot; scene: Scene; sceneNumber: number; number: number };

export function plannedShots(story: Story | null | undefined): PlannedShot[] {
  return (story?.scenes ?? []).flatMap((scene, s) => (scene.shots ?? []).map((shot, i) => ({ shot, scene, sceneNumber: s + 1, number: i + 1 })));
}

/** The planned shot beside a clip's own, for an extension; null when there is none or it is already made. */
export function neighbour(planned: readonly PlannedShot[], shotId: string | undefined, mode: 'before' | 'after', made: ReadonlySet<string>) {
  const at = planned.findIndex((p) => p.shot.id === shotId);
  if (!shotId || at < 0) return null;
  const next = planned[at + (mode === 'after' ? 1 : -1)];
  return next && !made.has(next.shot.id) ? next : null;
}

/** Planned shots that are on the timeline or being made right now. */
export function shotsInHand(clips: readonly { story_shot: string }[], jobs: readonly { shot_id?: string | null; status: string }[]): Set<string> {
  const making = jobs.filter((j) => j.status === 'queued' || j.status === 'submitting' || j.status === 'running').map((j) => j.shot_id ?? '');
  return new Set([...clips.map((c) => c.story_shot), ...making].filter(Boolean));
}

export type MakeAt = { mode: 'first' | 'after' | 'before'; clip: string };

/** Where on the timeline a planned shot belongs, going by the planned shots already there. */
export function whereToMake(planned: readonly PlannedShot[], clips: readonly { id: string; story_shot: string }[], shotId: string): MakeAt {
  if (!clips.length) return { mode: 'first', clip: '' };
  const order = new Map(planned.map((p, i) => [p.shot.id, i]));
  const mine = order.get(shotId) ?? 0;
  const known = clips.map((c) => ({ id: c.id, at: order.get(c.story_shot) })).filter((c): c is { id: string; at: number } => c.at !== undefined);
  const earlier = known.filter((c) => c.at <= mine).sort((a, b) => a.at - b.at).at(-1);
  if (earlier) return { mode: 'after', clip: earlier.id };
  const later = known.sort((a, b) => a.at - b.at)[0];
  if (later) return { mode: 'before', clip: later.id };
  return { mode: 'after', clip: clips.at(-1)!.id };
}

/**
 * Where a finished planned shot lands. Shots finish in any order, so one
 * asked for after a clip steps over planned shots that come before it.
 */
export function landing(
  planned: readonly PlannedShot[],
  clips: readonly { id: string; story_shot: string }[],
  shotId: string | undefined,
  place: Placement,
): Placement {
  const order = new Map(planned.map((p, i) => [p.shot.id, i]));
  const mine = order.get(shotId ?? '');
  if (mine === undefined || !clips.length) return place;
  if (place.mode === 'append') {
    const at = whereToMake(planned, clips, shotId!);
    return at.mode === 'first' ? place : { mode: at.mode, clip_id: at.clip };
  }
  let at = clips.findIndex((c) => c.id === place.clip_id);
  if (place.mode !== 'after' || at < 0) return place;
  for (let from = order.get(clips[at]!.story_shot); from !== undefined && clips[at + 1]; at++) {
    const next = order.get(clips[at + 1]!.story_shot);
    if (next === undefined || next <= from || next >= mine) break;
    from = next;
  }
  return { mode: 'after' as const, clip_id: clips[at]!.id };
}

/** Whether a shot should start on the last picture of the clip it follows, or on a new one. */
export function startsFresh(planned: readonly PlannedShot[], shotId: string, afterShot: string | undefined) {
  const at = planned.findIndex((p) => p.shot.id === shotId);
  const shot = planned[at]?.shot;
  if (!shot) return false;
  return !shot.continues || planned[at - 1]?.shot.id !== afterShot;
}

export type StoryPart = Given & { inShot: boolean };

/** Everyone and everything in the story, in the order a shot's pictures are sent. `inShot` marks those a planned shot shows. */
export function storyParts(story: Story, planned?: Pick<PlannedShot, 'shot' | 'scene'> | null): StoryPart[] {
  const seen = new Set(planned ? [...planned.shot.character_ids, planned.scene.location_id, ...planned.shot.object_ids] : []);
  const parts = (kind: Given['kind'], list: Story['characters']) =>
    list.map((p) => ({ ref: p.id, kind, name: p.name, look: p.description, inShot: seen.has(p.id) }));
  return [...parts('person', story.characters), ...parts('place', story.locations), ...parts('object', story.objects)];
}

export const sentence = (s: string) => (/[.!?…]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);
const sentences = (...parts: (string | undefined)[]) => parts.filter((s) => s?.trim()).map((s) => sentence(s!)).join(' ');

/** How the shot's people, place and objects look, in words, leaving out those whose pictures are sent with it. */
export function looksOf(story: Story, { shot, scene }: Pick<PlannedShot, 'shot' | 'scene'>, pictured: readonly string[]) {
  const people = story.characters.filter((c) => shot.character_ids.includes(c.id));
  const objects = story.objects.filter((o) => shot.object_ids.includes(o.id));
  const place = story.locations.find((l) => l.id === scene.location_id);
  const unseen = (p: { id: string; description: string }) => !pictured.includes(p.id) && p.description.trim();
  return [
    ...[...people, ...objects].filter(unseen).map((p) => sentence(`${p.name}: ${p.description}`)),
    sentences(place && unseen(place) ? place.description : '', scene.setting),
  ].filter(Boolean);
}

/**
 * The words for a planned shot's video, as few as will do. A picture it
 * starts on already shows the people, the place and the light, so only what
 * changes is said. With no picture the words set the scene too, except for
 * the parts in `pictured`, whose own pictures go along.
 */
export function videoPrompt(story: Story, planned: Pick<PlannedShot, 'shot' | 'scene'>, language: string, from: 'picture' | { pictured: readonly string[] }) {
  const { shot } = planned;
  const speaker = story.characters.find((c) => c.id === shot.speaker_id);
  const camera = shot.camera && sentence(`Camera: ${shot.camera}`);
  const heard = [
    shot.line ? `${speaker?.name ?? 'A voice'} says in ${language}: “${shot.line}”` : 'Nobody speaks.',
    shot.sound.trim() ? sentence(`Sound: ${shot.sound}`) : '',
  ];
  // With several people in the picture, where each one is tells the model who is who.
  const who = shot.character_ids.length > 1 ? shot.staging : '';
  const words =
    from === 'picture'
      ? [sentences(who), shot.prompt, camera, ...heard]
      : [sentences(shot.framing, shot.staging), shot.prompt, camera, sentences(shot.light), ...looksOf(story, planned, from.pictured), sentences(story.look), ...heard];
  return words.filter(Boolean).join('\n');
}
