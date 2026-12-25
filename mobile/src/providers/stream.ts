import { fetch as streamingFetch } from 'expo/fetch';

import { ProviderError } from './http';

/** Both services send something at least every 30 seconds, so a longer silence is a dead connection. */
const SILENCE_MS = 90_000;

type Request = { url: string; headers: Record<string, string>; body: object; signal?: AbortSignal; refusal: (status: number, body: unknown) => string };

/** Sends a question and hands over the reply as it arrives. */
export async function streamReply({ url, headers, body, signal, refusal }: Request, push: (chunk: string) => void) {
  const abort = new AbortController();
  const stop = () => abort.abort();
  signal?.addEventListener('abort', stop);
  let silence = setTimeout(stop, SILENCE_MS);
  try {
    if (signal?.aborted) stop();
    const response = await streamingFetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: abort.signal });
    if (!response.ok) throw new ProviderError(refusal(response.status, await response.json().catch(() => null)), response.status);
    const reader = response.body?.getReader();
    if (!reader) throw new ProviderError('Claude sent nothing back. Try again.', null);
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      clearTimeout(silence);
      silence = setTimeout(stop, SILENCE_MS);
      push(decoder.decode(value, { stream: true }));
    }
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    throw new ProviderError(signal?.aborted ? 'Stopped.' : DROPPED, null);
  } finally {
    clearTimeout(silence);
    signal?.removeEventListener('abort', stop);
  }
}

export const DROPPED = 'The connection to Claude dropped. Try again.';
export const DECLINED = 'Claude declined to write this. Try changing the idea.';
export const INCOMPLETE = 'Claude’s answer came back incomplete. Try again.';
