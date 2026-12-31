import { z } from 'zod';

/**
 * The app's data shapes. The catalogue is checked against these when the
 * bundled snapshot loads (it mirrors moviecrew/catalogue.py); the timeline
 * shapes match the studio's sequence format, so a film could move between
 * the phone and the studio later.
 */

const hex = z.string().regex(/^#[0-9A-Fa-f]{6}$/);

export const genreSchema = z.object({
  id: z.string(),
  label: z.string(),
  tagline: z.string(),
  writer: z.string(),
  palette: z.tuple([hex, hex]),
});

export const formatSchema = z.object({
  id: z.string(),
  label: z.string(),
  tagline: z.string(),
  aspect_ratio: z.string().regex(/^\d+:\d+$/),
  target_minutes: z.tuple([z.number(), z.number()]),
  flow: z.string(),
  icon: z.string(),
});

export const tierSchema = z.object({
  id: z.string(),
  label: z.string(),
  model: z.string(),
  resolution: z.string(),
  audio: z.boolean(),
  usd_per_second: z.number().positive(),
  price_is_live: z.boolean(),
});

export const directorStyleSchema = z.object({
  id: z.string(),
  label: z.string(),
  tagline: z.string(),
  look: z.string(),
  pacing: z.string(),
  tier: z.string(),
  suits: z.array(z.string()),
  palette: z.tuple([hex, hex]),
});

export const catalogueSchema = z.object({
  genres: z.array(genreSchema).min(1),
  formats: z.array(formatSchema).min(1),
  tiers: z.array(tierSchema).min(1),
  director_styles: z.array(directorStyleSchema).min(1),
});

export type Genre = z.infer<typeof genreSchema>;
export type Format = z.infer<typeof formatSchema>;
export type Tier = z.infer<typeof tierSchema>;
export type DirectorStyle = z.infer<typeof directorStyleSchema>;
export type Catalogue = z.infer<typeof catalogueSchema>;

/* ---- timeline ---------------------------------------------------------- */

export const takeSchema = z.object({ media_id: z.string(), source_in: z.number().int(), source_out: z.number().int() });

export const clipSchema = z
  .object({
    id: z.string(),
    takes: z.array(takeSchema).min(1),
    active: z.number().int(),
    mute: z.boolean(),
    gain_db: z.number(),
    story_shot: z.string().optional().default(''),
    /** How many times faster it plays than it was filmed; absent is 1. */
    speed: z.number().positive().optional(),
    /** Edits explained in lib/edits.ts; absent leaves the picture as it is. */
    framing: z
      .object({
        fit: z.enum(['cover', 'contain']).nullable(),
        turns: z.number().int(),
        angle: z.number(),
        scale: z.number().positive(),
        x: z.number(),
        y: z.number(),
        flip: z.boolean(),
      })
      .optional(),
    colour: z.object({ brightness: z.number(), contrast: z.number(), saturation: z.number(), warmth: z.number() }).optional(),
    /** How it takes over from the clip before (lib/layers.ts); absent is a plain cut. */
    transition: z.object({ kind: z.enum(['dissolve', 'black', 'flash', 'slide', 'wipe', 'zoom']), seconds: z.number().positive() }).optional(),
  })
  .passthrough();

export const sequenceSchema = z
  .object({
    version: z.number(),
    rate: z.object({ num: z.number().int().positive(), den: z.number().int().positive() }),
    canvas: z.object({ aspect_ratio: z.string(), fit: z.string(), resolution: z.string() }),
    primary: z.array(clipSchema),
    lanes: z.array(z.unknown()),
    /** Words over the film, in film frames. Placed as a clip's framing is: from the middle, in frame widths and heights. */
    titles: z
      .array(
        z.object({
          id: z.string(),
          text: z.string(),
          start: z.number().int(),
          frames: z.number().int().positive(),
          style: z.enum(['poster', 'block', 'plain', 'caption']),
          ink: z.string(),
          x: z.number(),
          y: z.number(),
          scale: z.number().positive(),
          angle: z.number(),
          fade: z.boolean(),
        }),
      )
      .optional(),
    /** One song under the whole film, from `start` seconds into it. */
    music: z.object({ media_id: z.string(), name: z.string(), seconds: z.number().positive(), start: z.number(), volume: z.number(), fade: z.boolean() }).optional(),
  })
  .passthrough();

export const sequenceStateSchema = z.object({
  revision: z.number().int(),
  can_undo: z.boolean().optional(),
  can_redo: z.boolean().optional(),
  sequence: sequenceSchema,
  media: z.record(
    z.string(),
    z
      .object({ kind: z.string().nullable().optional(), duration_s: z.number().nullable().optional(), frames: z.number().nullable().optional() })
      .passthrough()
      .nullable(),
  ),
});

export const filmItemSchema = z
  .object({
    id: z.string(),
    kind: z.string(),
    status: z.string(),
    error: z.string().nullable().optional(),
    video_url: z.string().nullable().optional(),
    duration_s: z.number().nullable().optional(),
    prompt: z.string().optional(),
    model: z.string().optional(),
    shot_id: z.string().optional(),
    created: z.number().optional(),
    place: z.object({ mode: z.enum(['append', 'after', 'before', 'take']), clip_id: z.string() }).nullable().optional(),
    placed_clip_id: z.string().nullable().optional(),
    place_error: z.string().nullable().optional(),
    dismissed: z.boolean().optional(),
  })
  .passthrough();

export const videoModelSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    duration_max: z.number(),
    durations: z.array(z.number()),
    ratios: z.array(z.string()),
    resolutions: z.array(z.string()),
    audio: z.boolean(),
    frame_positions: z.array(z.string()),
    picture_as_reference: z.boolean().optional().default(false),
    from_text: z.boolean().optional().default(false),
    audio_always: z.boolean().optional().default(false),
  })
  .passthrough();

export type Clip = z.infer<typeof clipSchema>;
export type Sequence = z.infer<typeof sequenceSchema>;
export type SequenceState = z.infer<typeof sequenceStateSchema>;
export type FilmItem = z.infer<typeof filmItemSchema>;
export type VideoModel = z.infer<typeof videoModelSchema>;
