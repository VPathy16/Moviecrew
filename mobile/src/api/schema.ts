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
