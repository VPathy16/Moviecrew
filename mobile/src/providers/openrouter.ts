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

/** One picture from words and a reference image, as a data: URL. */
export async function drawPicture(key: string, prompt: string, reference: string, model = IMAGE_MODEL) {
  const body = await fetchJson<{ choices?: { message?: { images?: { image_url?: { url?: string } }[]; content?: string } }[] }>(
    `${API}/chat/completions`,
    {
      method: 'POST',
      headers: headers(key),
      timeoutMs: 180_000,
      body: JSON.stringify({
        model,
        modalities: ['image', 'text'],
        messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: reference } }] }],
      }),
    },
  );
  const message = body.choices?.[0]?.message;
  const url = message?.images?.[0]?.image_url?.url;
  if (url) return url;
  throw new ProviderError(message?.content ? `No picture came back: ${message.content.slice(0, 160)}` : 'No picture came back.', null);
}
