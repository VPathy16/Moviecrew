import type { VideoModel } from '../api/schema.ts';

/**
 * The library: people, places and objects that look the same in every shot
 * and every film. Pure (library.test.ts): what an entry is, how one is
 * drawn, how a film casts it, and how its picture is explained to a video
 * model.
 */

export type Kind = 'person' | 'place' | 'object';

export type LibraryItem = {
  id: string;
  kind: Kind;
  name: string;
  /** What it looks like, in words. Empty when a photo says it all. */
  look: string;
  /** The picture file on the phone, or null while there is none. */
  picture: string | null;
  /** Drawn by the app rather than photographed. */
  drawn: boolean;
  /** The person's own photo, kept beside what was drawn from it. */
  photo?: string | null;
  created: number;
};

export const KINDS: { value: Kind; label: string; one: string }[] = [
  { value: 'person', label: 'People', one: 'a person' },
  { value: 'place', label: 'Places', one: 'a place' },
  { value: 'object', label: 'Objects', one: 'an object' },
];

/** The photo an entry has: kept beside its drawing, or the picture itself. */
export const photoOf = (item: LibraryItem) => item.photo ?? (item.drawn ? null : item.picture);

/** Whether an entry is a person known only from a photo, which shows one side of them. */
export const needsSheet = (item: LibraryItem) => item.kind === 'person' && item.picture !== null && !item.drawn;

/** The entry's name on screen. */
export const nameOf = (item: Pick<LibraryItem, 'name'>) => item.name.trim() || 'No name';

/* ---- drawing one ----------------------------------------------------------- */

const ending = (s: string) => (/[.!?…]$/.test(s) ? s : `${s}.`);

/** The shape each kind is drawn in. */
export const DRAWN_RATIO: Record<Kind, string> = { person: '16:9', place: '16:9', object: '1:1' };

/** A person is a character sheet: the face large at the left, where tiles crop to, then the whole figure from three sides. */
export function drawPrompt(item: Pick<LibraryItem, 'kind' | 'name' | 'look'>, { from, style }: { from: boolean; style?: string }) {
  const look = item.look.trim();
  const subject = [item.name.trim(), look].filter(Boolean).join(': ');
  const layout = {
    person:
      'Create a character sheet of one person. The left third is a large, clear, front-facing close-up of the face. To its right the same person stands full length three times: from the front, from the side and from the back. ' +
      'Same face, hair, build and clothes in every view, arms relaxed, head to feet in the picture. A plain neutral background and even light. Nobody else in the picture.',
    place: 'Create one wide view of this place that shows its layout, materials and light. No people.',
    object: 'Create one clear three-quarter view of this object, whole, on a plain neutral background in even light. No people or hands.',
  }[item.kind];
  const keep = {
    person: 'Keep the identity of the person in the reference image exactly: the same face, age, hair and build. Keep their clothes unless the description says otherwise.',
    place: 'Keep the place in the reference image recognisable: the same layout and materials. Change only what the description asks for.',
    object: 'Keep the object in the reference image exactly, changing only what the description asks for.',
  }[item.kind];
  return [
    layout,
    ...(from ? [keep] : []),
    ...(subject ? [ending(`Subject: ${subject}`)] : []),
    ...(style?.trim() ? [ending(`Colour and texture suit this film: ${style.trim()}`)] : []),
    'No text, labels or borders.',
  ].join('\n');
}

/* ---- casting a film ----------------------------------------------------------- */

/** Which library entry plays each part: the story's own id for the part, then the entry's id. */
export type Cast = Record<string, string>;

/** An entry as Claude and the video prompt know it. The name is empty until someone chooses one. */
export type Given = { ref: string; kind: Kind; name: string; look: string };

/** A short plain id from a name, such as "tea_stall", that no other part uses. */
export function partId(name: string, kind: Kind, taken: ReadonlySet<string>) {
  const plain = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const base = plain || kind;
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}_${n}`;
  return id;
}

/** The cast of a new film, from the entries picked for it. */
export function castFrom(items: readonly LibraryItem[]): Cast {
  const cast: Cast = {};
  for (const item of items) cast[partId(item.name, item.kind, new Set(Object.keys(cast)))] = item.id;
  return cast;
}

/** The film's parts whose entry is still in the library. */
export function castItems(cast: Cast | undefined, library: readonly LibraryItem[]) {
  return Object.entries(cast ?? {}).flatMap(([ref, id]) => {
    const item = library.find((x) => x.id === id);
    return item ? [{ ref, item }] : [];
  });
}

export const givenFrom = (cast: Cast | undefined, library: readonly LibraryItem[]): Given[] =>
  castItems(cast, library).map(({ ref, item }) => ({ ref, kind: item.kind, name: item.name.trim(), look: item.look.trim() }));

/* ---- sending pictures with a shot --------------------------------------------- */

/** Every model listed below takes at least this many. */
export const MAX_REFERENCES = 6;

/**
 * Models that keep to reference pictures when no frame is pinned. OpenRouter
 * has no field for this, so the list is kept by hand from each model's page;
 * all but Seedance 2.6 match CHARACTER_VIDEO_MODELS in
 * moviecrew/portal/film_workflow.py.
 */
const TAKES_REFERENCES = new Set([
  'alibaba/happywan', 'alibaba/happywan-prime', 'alibaba/wan-3.0', 'alibaba/happyhorse-1.0', 'alibaba/happyhorse-1.1',
  'black-forest-labs/flux-3-1-video',
  'bytedance/seedance-2.0', 'bytedance/seedance-2.0-fast', 'bytedance/seedance-2.0-mini', 'bytedance/seedance-2.5', 'bytedance/seedance-2.5-flash',
  'bytedance/seedance-2.6', 'bytedance/seedance-2.6-flash',
  'google/gemini-omni-1.1-flash', 'google/gemini-omni-1.2-flash',
  'heygen/heygen-video-1', 'minimax/hailuo-3', 'meta/muse-video-2', 'x-ai/grok-imagine-video',
]);

export const takesReferences = (model: Pick<VideoModel, 'id'>) => TAKES_REFERENCES.has(model.id);

/** Entries whose name is written in the shot's words. */
export function named<T extends Pick<LibraryItem, 'name'>>(words: string, items: readonly T[]) {
  const text = words.toLocaleLowerCase();
  const letter = /[\p{L}\p{N}]/u;
  return items.filter(({ name }) => {
    const wanted = name.trim().toLocaleLowerCase();
    if (!wanted) return false;
    for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + 1)) {
      // Whole words only, so "Ana" isn't found in "banana".
      if (!letter.test(text[at - 1] ?? ' ') && !letter.test(text[at + wanted.length] ?? ' ')) return true;
    }
    return false;
  });
}

/** Tells the model which picture is whom. The pictures go in the same order. */
export function withReferences(prompt: string, pictures: readonly { name: string; kind: Kind }[]) {
  if (!pictures.length) return prompt;
  const what = { person: '', place: 'the place, ', object: 'the object, ' };
  const list = pictures.map((p, i) => `image ${i + 1} is ${what[p.kind]}${p.name.trim() || `the ${p.kind} it shows`}`).join('; ');
  const people = pictures.some((p) => p.kind === 'person');
  return [
    prompt,
    `Reference images: ${list}.`,
    `Keep ${people ? 'each person’s face, hair, build and clothes, and ' : ''}every place and object the same as in its image.` +
      (people ? ' An image can be a sheet showing one person several times; they appear once in the video.' : '') +
      ' Use the images for looks only, not as the first frame.',
  ].join('\n');
}
