import { z } from 'zod';

/**
 * The shapes the MovieCrew API returns, checked at the edge. A response that
 * does not match fails loudly here instead of rendering half a screen.
 * Mirrors moviecrew/catalogue.py.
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

export const planStartSchema = z.object({
  session_id: z.string(),
  status: z.string(),
});

export const projectSummarySchema = z.object({
  id: z.string(),
  title: z.string().nullable().optional(),
  thumbnail_url: z.string().nullable().optional(),
}).passthrough();

export const projectListSchema = z.object({ projects: z.array(projectSummarySchema) });

export type Genre = z.infer<typeof genreSchema>;
export type Format = z.infer<typeof formatSchema>;
export type Tier = z.infer<typeof tierSchema>;
export type DirectorStyle = z.infer<typeof directorStyleSchema>;
export type Catalogue = z.infer<typeof catalogueSchema>;
export type ProjectSummary = z.infer<typeof projectSummarySchema>;

export const planStages = ['director', 'writer', 'designer', 'cinematography', 'editor', 'prompting', 'complete'] as const;

export const planStatusSchema = z
  .object({
    session_id: z.string(),
    // queued | running | complete | failed, plus pauses such as director_review: kept open so a
    // new server state never breaks an older app.
    status: z.string(),
    stage: z.string(),
    scene_count: z.number(),
    scenes_completed: z.number(),
    shot_count: z.number(),
    error: z.string().nullable(),
    title: z.string().optional().default(''),
    logline: z.string().optional().default(''),
  })
  .passthrough();

export type PlanStatus = z.infer<typeof planStatusSchema>;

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
  })
  .passthrough();

export const sequenceSchema = z
  .object({
    version: z.number(),
    rate: z.object({ num: z.number().int().positive(), den: z.number().int().positive() }),
    canvas: z.object({ aspect_ratio: z.string(), fit: z.string(), resolution: z.string() }),
    primary: z.array(clipSchema),
    lanes: z.array(z.unknown()),
  })
  .passthrough();

export const sequenceStateSchema = z.object({
  revision: z.number().int(),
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
    place: z.object({ mode: z.enum(['append', 'after', 'before']), clip_id: z.string() }).nullable().optional(),
    placed_clip_id: z.string().nullable().optional(),
    place_error: z.string().nullable().optional(),
  })
  .passthrough();

export const filmItemsSchema = z.object({ items: z.array(filmItemSchema) });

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

export const videoModelsSchema = z.object({ models: z.array(videoModelSchema), offline: z.boolean() });

export const boundarySchema = z.object({
  frame_id: z.string(),
  shot_id: z.string(),
  anchor_position: z.enum(['first_frame', 'last_frame']),
  image_url: z.string(),
  suggested_prompt: z.string().optional(),
});

export const drawnFrameSchema = z.object({
  frame_id: z.string(),
  shot_id: z.string(),
  image_url: z.string(),
  cost: z.number().nullable().optional(),
});

export const estimateSchema = z.object({ cost: z.number().nullable(), offline: z.boolean() });

export const projectDetailSchema = z
  .object({
    id: z.string(),
    status: z.string(),
    creative_brief: z.object({ video_model: z.string().optional(), video_resolution: z.string().optional() }).passthrough().nullable().optional(),
    project: z
      .object({
        title: z.string(),
        logline: z.string().optional().default(''),
        scenes: z.array(
          z
            .object({
              id: z.string(),
              shots: z.array(z.object({ id: z.string(), description: z.string().optional().default('') }).passthrough()),
            })
            .passthrough(),
        ),
        render_plan: z
          .object({
            order: z.array(z.string()).optional().default([]),
            intents: z.array(z.object({ shot_id: z.string(), description: z.string() }).passthrough()).optional().default([]),
          })
          .passthrough()
          .nullable()
          .optional(),
      })
      .passthrough(),
  })
  .passthrough();

export type Clip = z.infer<typeof clipSchema>;
export type Sequence = z.infer<typeof sequenceSchema>;
export type SequenceState = z.infer<typeof sequenceStateSchema>;
export type FilmItem = z.infer<typeof filmItemSchema>;
export type VideoModel = z.infer<typeof videoModelSchema>;
export type Boundary = z.infer<typeof boundarySchema>;
export type ProjectDetail = z.infer<typeof projectDetailSchema>;
