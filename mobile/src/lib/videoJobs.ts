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
  /** data: URLs of pictures to follow: the cast, or a frame for models that can't pin one. */
  references?: readonly string[];
  /** https: or data: URL of a video whose movement is copied; goes with a reference. */
  motion?: string;
  /** Sent only to models that list tasks: without it some treat a video as one to edit. */
  task?: 'generate' | 'edit';
};

export function videoBody(r: VideoJobRequest) {
  const frames = [
    ...(r.first_frame ? [{ type: 'image_url', image_url: { url: r.first_frame }, frame_type: 'first_frame' }] : []),
    ...(r.last_frame ? [{ type: 'image_url', image_url: { url: r.last_frame }, frame_type: 'last_frame' }] : []),
  ];
  const references = frames.length
    ? []
    : [
        ...(r.motion ? [{ type: 'video_url', video_url: { url: r.motion } }] : []),
        ...(r.references ?? []).map((url) => ({ type: 'image_url', image_url: { url } })),
      ];
  return {
    model: r.model,
    prompt: r.prompt,
    resolution: r.resolution,
    // An edit keeps the length, shape and sound of its source, but Gemini Omni wants the length said.
    ...(r.task === 'edit' ? (r.model.startsWith('google/gemini-omni') ? { duration: r.duration } : {}) : { duration: r.duration, aspect_ratio: r.aspect_ratio, generate_audio: r.generate_audio }),
    ...(frames.length ? { frame_images: frames } : {}),
    ...(references.length ? { input_references: references } : {}),
    ...(r.task ? { task: r.task } : {}),
  };
}

export type JobState = { state: 'running' } | { state: 'done'; url: string; cost: number | null } | { state: 'failed'; error: string };

const DONE = new Set(['succeeded', 'success', 'completed', 'complete']);
const FAILED = new Set(['failed', 'error', 'cancelled', 'canceled']);

/** ByteDance's code for a picture it takes for a real person's face; no setting turns that off. */
const REAL_FACE = /PrivacyInformation|may contain real person/i;

function refusal(error: string | undefined) {
  if (error && REAL_FACE.test(error)) return 'This model refuses pictures that look like a real person. Make the shot with Wan 3.0 or HappyWan instead.';
  return error || 'The model could not make this shot.';
}

export function jobState(payload: Record<string, unknown>): JobState {
  const status = String(payload.status ?? '').toLowerCase();
  if (FAILED.has(status)) {
    const error = typeof payload.error === 'string' ? payload.error : (payload.error as { message?: string } | undefined)?.message;
    return { state: 'failed', error: refusal(error) };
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

