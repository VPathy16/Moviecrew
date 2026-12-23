/**
 * The request and reply shapes of OpenRouter's video API (POST /videos,
 * GET /videos/{id}), pure so they are tested in node (videoJobs.test.ts).
 */

export type VideoJobRequest = {
  model: string;
  prompt: string;
  duration: number;
  aspect_ratio: string;
  resolution: string;
  generate_audio: boolean;
  /** data: URLs of the frames to pin. */
  first_frame?: string;
  last_frame?: string;
  /** data: URL of a picture to follow, for models that can't pin a frame. */
  reference?: string;
};

export function videoBody(r: VideoJobRequest) {
  const frames = [
    ...(r.first_frame ? [{ type: 'image_url', image_url: { url: r.first_frame }, frame_type: 'first_frame' }] : []),
    ...(r.last_frame ? [{ type: 'image_url', image_url: { url: r.last_frame }, frame_type: 'last_frame' }] : []),
  ];
  return {
    model: r.model,
    prompt: r.prompt,
    duration: r.duration,
    aspect_ratio: r.aspect_ratio,
    resolution: r.resolution,
    generate_audio: r.generate_audio,
    ...(frames.length ? { frame_images: frames } : {}),
    ...(!frames.length && r.reference ? { input_references: [{ type: 'image_url', image_url: { url: r.reference } }] } : {}),
  };
}

export type JobState = { state: 'running' } | { state: 'done'; url: string; cost: number | null } | { state: 'failed'; error: string };

const DONE = new Set(['succeeded', 'success', 'completed', 'complete']);
const FAILED = new Set(['failed', 'error', 'cancelled', 'canceled']);

export function jobState(payload: Record<string, unknown>): JobState {
  const status = String(payload.status ?? '').toLowerCase();
  if (FAILED.has(status)) {
    const error = typeof payload.error === 'string' ? payload.error : (payload.error as { message?: string } | undefined)?.message;
    return { state: 'failed', error: error || 'The model could not make this shot.' };
  }
  if (!DONE.has(status)) return { state: 'running' };
  const unsigned = payload.unsigned_urls;
  const url =
    (Array.isArray(unsigned) && typeof unsigned[0] === 'string' ? unsigned[0] : null) ??
    (['video_url', 'url', 'output_url'].map((k) => payload[k]).find((v) => typeof v === 'string') as string | undefined);
  if (!url) return { state: 'failed', error: 'The shot finished but no video came back.' };
  const usage = payload.usage as { cost?: unknown } | undefined;
  return { state: 'done', url, cost: typeof usage?.cost === 'number' ? usage.cost : null };
}

