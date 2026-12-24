import type { CatalogueEntry } from '@/lib/videoModels';

import { jobState, videoBody, type VideoJobRequest } from '@/lib/videoJobs';

import { fetchJson, ProviderError } from './http';

/**
 * OpenRouter, called straight from the phone with the person's own key:
 * the video catalogue, video jobs, and pictures (for Extend before's
 * starting frame). The endpoints and payload shapes are the ones the studio
 * uses in moviecrew/render_openrouter.py and image_openrouter.py.
 */

export const API = 'https://openrouter.ai/api/v1';
export const IMAGE_MODEL = 'google/gemini-nano-banana-3';
/** About what one 1K picture costs: $0.00003 for each of its 1,100 to 1,300 tokens. */
export const PICTURE_USD = 0.04;

const headers = (key: string) => ({
  Authorization: `Bearer ${key}`,
  'Content-Type': 'application/json',
  'HTTP-Referer': 'https://github.com/VPathy16/Moviecrew',
  'X-Title': 'MovieCrew',
});

/** The public catalogue of video models; no key needed. */
export async function videoCatalogue(signal?: AbortSignal) {
  const body = await fetchJson<{ data?: CatalogueEntry[] }>(`${API}/videos/models`, { signal });
  return body.data ?? [];
}

/** Checks a key; returns the credit left in dollars when the account has a limit. */
export async function checkKey(key: string) {
  const body = await fetchJson<{ data?: { limit_remaining?: number | null } }>(`${API}/key`, { headers: headers(key), timeoutMs: 15_000 });
  return { remaining: body.data?.limit_remaining ?? null };
}

export async function submitVideo(key: string, r: VideoJobRequest) {
  const body = await fetchJson<{ id?: string; request_id?: string }>(`${API}/videos`, {
    method: 'POST',
    headers: headers(key),
    body: JSON.stringify(videoBody(r)),
    timeoutMs: 120_000,
  });
  const id = body.id ?? body.request_id;
  if (!id) throw new ProviderError('OpenRouter did not start the job.', null);
  return id;
}

export async function pollVideo(key: string, id: string) {
  return jobState(await fetchJson<Record<string, unknown>>(`${API}/videos/${encodeURIComponent(id)}`, { headers: headers(key) }));
}

/**
 * A web address for a finished video that opens without the key, or null
 * once OpenRouter no longer keeps its copy. Anyone holding it can fetch the
 * video until it expires, so it only ever goes back to OpenRouter.
 */
export async function videoLink(key: string, id: string) {
  const body = await fetchJson<{ urls?: string[] | null; expires_at?: number | null }>(`${API}/videos/${encodeURIComponent(id)}`, { headers: headers(key) });
  const stillGood = !body.expires_at || body.expires_at * 1000 > Date.now() + 10 * 60_000;
  return (stillGood && body.urls?.[0]) || null;
}

/** Auth for downloading a finished video: OpenRouter's result URLs are unsigned. */
export const downloadHeaders = (key: string, url: string) => (url.includes('openrouter.ai') ? { Authorization: `Bearer ${key}` } : undefined);

/** One picture from words and any reference images, as a data: URL. The studio's request (moviecrew/image_studio.py). */
export async function drawPicture(key: string, prompt: string, references: readonly string[] = [], ratio?: string, model = IMAGE_MODEL) {
  const body = await fetchJson<{ data?: { b64_json?: string; media_type?: string }[] }>(`${API}/images`, {
    method: 'POST',
    headers: headers(key),
    timeoutMs: 180_000,
    body: JSON.stringify({
      model,
      prompt,
      resolution: '1K',
      ...(ratio ? { aspect_ratio: ratio } : {}),
      ...(references.length ? { input_references: references.map((url) => ({ type: 'image_url', image_url: { url } })) } : {}),
    }),
  });
  const picture = body.data?.[0];
  if (!picture?.b64_json) throw new ProviderError('No picture came back.', null);
  return `data:${picture.media_type ?? (picture.b64_json.startsWith('/9j/') ? 'image/jpeg' : 'image/png')};base64,${picture.b64_json}`;
}
