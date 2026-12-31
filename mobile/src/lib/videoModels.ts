import type { VideoModel } from '../api/schema.ts';

/**
 * OpenRouter's public video catalogue (GET /api/v1/videos/models), read on
 * the phone: which models the app offers and what a shot will cost. Pure,
 * tested in videoModels.test.ts against entries copied from the live list.
 */

export type CatalogueEntry = {
  id: string;
  name?: string;
  supported_frame_images?: string[] | null;
  supported_durations?: number[] | null;
  supported_resolutions?: string[] | null;
  supported_aspect_ratios?: string[] | null;
  generate_audio?: boolean | null;
  pricing_skus?: Record<string, string | number> | null;
  supported_tasks?: string[] | null;
  required_input_modalities?: string[] | null;
  input_modalities?: ({ type?: string } | string)[] | null;
};

/** Models that refuse to stay silent (generate_audio=false is rejected). */
const ALWAYS_AUDIO = new Set(['meta/muse-video-2', 'google/gemini-omni-1.2-flash', 'google/gemini-omni-1.1-flash']);

/** The models the app can use, in the shape its screens already read. */
export function videoModelsFrom(entries: readonly CatalogueEntry[]): VideoModel[] {
  const models: VideoModel[] = [];
  for (const e of entries) {
    const durations = (e.supported_durations ?? []).filter((d) => Number.isInteger(d) && d > 0).sort((a, b) => a - b);
    if (!durations.length) continue;
    const frames = (e.supported_frame_images ?? []).filter((p) => p === 'first_frame' || p === 'last_frame');
    const needs = e.required_input_modalities ?? [];
    const fromText = needs.every((m) => m === 'text');
    if (!fromText && !frames.includes('first_frame')) continue;
    const kinds = (e.input_modalities ?? []).map((m) => (typeof m === 'string' ? m : m.type));
    models.push({
      id: e.id,
      name: (e.name ?? e.id).replace(/^[^:]+:\s*/, ''),
      duration_max: durations.at(-1)!,
      durations,
      ratios: e.supported_aspect_ratios?.length ? e.supported_aspect_ratios : ['16:9'],
      resolutions: e.supported_resolutions?.length ? e.supported_resolutions : ['720p'],
      audio: e.generate_audio === true,
      frame_positions: frames,
      picture_as_reference: !frames.includes('first_frame') && kinds.includes('image'),
      from_text: fromText,
      audio_always: ALWAYS_AUDIO.has(e.id),
    });
  }
  return models;
}

const SHORT_SIDE: Record<string, number> = { '360p': 360, '480p': 480, '720p': 720, '768p': 768, '1080p': 1080, '2k': 1440, '4k': 2160 };

/** Width and height of a frame at a resolution name and aspect ratio. */
export function frameSize(resolution: string, ratio: string) {
  const short = SHORT_SIDE[resolution.toLowerCase()] ?? 720;
  const [w = 16, h = 9] = ratio.split(':').map(Number);
  const long = Math.round((short * Math.max(w, h)) / Math.min(w, h));
  return w >= h ? { width: long, height: short } : { width: short, height: long };
}

/**
 * The price of one shot in US dollars, or null when the catalogue doesn't
 * say. OpenRouter prices video per second (in dollars or cents, by size and
 * sound) or per video token; tokens are counted the way ByteDance bills
 * them, width × height × 24 fps ÷ 1024 per second, so those are estimates.
 */
export function shotPrice(entry: CatalogueEntry | undefined, o: { seconds: number; resolution: string; ratio: string; audio: boolean; inputSeconds?: number }): number | null {
  const skus = entry?.pricing_skus ?? {};
  const num = (key: string) => (key in skus ? Number(skus[key]) : undefined);
  const res = o.resolution.toLowerCase();
  const pick = (keys: string[]) => keys.map(num).find((v) => v !== undefined && Number.isFinite(v));
  let total: number | undefined;
  const dollars = pick([
    ...(o.audio ? [`duration_seconds_with_audio_${res}`, 'duration_seconds_with_audio'] : []),
    `duration_seconds_without_audio_${res}`,
    `duration_seconds_${res}`,
    `video_output_seconds_${res}`,
    'duration_seconds_without_audio',
    'duration_seconds',
    ...(o.audio ? [] : ['duration_seconds_with_audio']),
  ]);
  if (dollars !== undefined) total = dollars * o.seconds;
  if (total === undefined) {
    const cents = pick([`cents_per_second_output_${res}`, `cents_per_video_output_second_${res}`, 'cents_per_second_output']);
    if (cents !== undefined) total = (cents / 100) * o.seconds;
  }
  if (total === undefined) {
    const perToken = pick([`video_tokens_${res}`, ...(o.audio ? [] : ['video_tokens_without_audio']), 'video_tokens']);
    if (perToken !== undefined) {
      const { width, height } = frameSize(o.resolution, o.ratio);
      total = ((width * height * 24) / 1024) * o.seconds * perToken;
    }
  }
  if (total === undefined) return null;
  // A video sent along is billed by the second too, where the catalogue lists a rate.
  total += (pick([`input_video_seconds_${res}`, 'input_video_seconds', 'video_input_seconds']) ?? 0) * (o.inputSeconds ?? 0);
  const floor = num('minimum_cents_per_generation');
  return Math.max(total, floor ? floor / 100 : 0);
}
