import type { VideoModel } from '../api/schema.ts';

/**
 * Choices for a generation, kept pure (generate.test.ts). Which models can
 * do a job depends on what the job pins: nothing (opening shot), a first
 * frame (extend after) or a first and a last frame (extend before).
 */

export type GenerateMode = 'first' | 'before' | 'after';

export function capableModels(models: readonly VideoModel[], mode: GenerateMode) {
  return models.filter((m) => {
    if (mode === 'first') return m.from_text;
    if (mode === 'before') return m.frame_positions.includes('first_frame') && m.frame_positions.includes('last_frame');
    return m.frame_positions.includes('first_frame') || m.picture_as_reference;
  });
}

/** The film's director-tier model when it can do the job, else the first that can. */
export function defaultModel(models: readonly VideoModel[], preferred?: string) {
  return models.find((m) => m.id === preferred) ?? models[0] ?? null;
}

const COMMON_DURATIONS = [4, 5, 6, 8, 10];
/** Lengths offered when a model takes any whole number of seconds: a row of pills, not forty. */
const OFFERED = [3, 4, 5, 6, 8, 10, 12, 15];

export function durationsFor(model: VideoModel) {
  const all = [...model.durations].sort((a, b) => a - b);
  if (!all.length) return COMMON_DURATIONS.filter((d) => d <= model.duration_max);
  const offered = all.filter((d) => OFFERED.includes(d));
  return all.length > 8 && offered.length ? offered : all;
}

/** The length to start on: the planned one, or the nearest the model makes (the longer of two), else 5 s. */
export function defaultDuration(model: VideoModel, planned?: number) {
  const options = durationsFor(model);
  if (planned && options.length) return options.reduce((best, d) => (Math.abs(d - planned) <= Math.abs(best - planned) ? d : best));
  return options.includes(5) ? 5 : (options[0] ?? Math.min(5, model.duration_max));
}

export function pickResolution(model: VideoModel, preferred?: string) {
  if (preferred && model.resolutions.includes(preferred)) return preferred;
  return model.resolutions.includes('720p') ? '720p' : (model.resolutions[0] ?? '720p');
}

/** Sharpness order, lowest first: 480p, 720p, 1080p, 1440p, then 4K. */
export function sortResolutions(resolutions: readonly string[]) {
  const lines = (r: string) => (/^(4k|2160p)$/i.test(r) ? 2160 : Number.parseInt(r, 10) || 0);
  return [...new Set(resolutions)].sort((a, b) => lines(a) - lines(b));
}

export function pickRatio(model: VideoModel, wanted: string) {
  return model.ratios.includes(wanted) ? wanted : null;
}

/** The film's own model first, then the other catalogue tiers' models, then the rest by name. */
export function orderModels(models: readonly VideoModel[], first: readonly (string | undefined)[]) {
  const rank = (m: VideoModel) => {
    const i = first.indexOf(m.id);
    return i < 0 ? first.length : i;
  };
  return [...models].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}
