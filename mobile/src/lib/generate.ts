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

export function durationsFor(model: VideoModel) {
  if (model.durations.length) return [...model.durations].sort((a, b) => a - b);
  return COMMON_DURATIONS.filter((d) => d <= model.duration_max);
}

export function defaultDuration(model: VideoModel) {
  const options = durationsFor(model);
  return options.includes(5) ? 5 : (options[0] ?? Math.min(5, model.duration_max));
}

export function pickResolution(model: VideoModel, preferred?: string) {
  if (preferred && model.resolutions.includes(preferred)) return preferred;
  return model.resolutions.includes('720p') ? '720p' : (model.resolutions[0] ?? '720p');
}

export function pickRatio(model: VideoModel, wanted: string) {
  return model.ratios.includes(wanted) ? wanted : null;
}
