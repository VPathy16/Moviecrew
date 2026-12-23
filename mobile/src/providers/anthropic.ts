import { fetch as streamingFetch } from 'expo/fetch';

import { claudeStream, replyJson } from '@/lib/claudeStream';

import { fetchJson, ProviderError, reasonOf } from './http';

/**
 * Anthropic, called from the phone with the person's own key. Plain HTTP,
 * because Anthropic's TypeScript SDK does not support React Native.
 */

const API = 'https://api.anthropic.com/v1';
const MODEL = 'claude-opus-5-6';
/** Dollars per million tokens for MODEL, for showing what the writing cost. */
const PRICE = { input: 4, output: 20 };
/** The API sends a ping at least every 30 seconds, so a longer silence is a dead connection. */
const SILENCE_MS = 90_000;

const headers = (key: string) => ({
  'x-api-key': key,
  'anthropic-version': '2026-10-21',
  'anthropic-dangerous-direct-browser-access': 'true',
  'content-type': 'application/json',
});

export async function checkKey(key: string) {
  await fetchJson(`${API}/models?limit=1`, { headers: headers(key), timeoutMs: 15_000 });
}

export type Ask = { system: string; user: string; schema: object; signal?: AbortSignal };

function refusal(status: number, body: unknown) {
  const reason = reasonOf(body);
  if (status === 401) return 'Anthropic refused the key. Check it in Settings.';
  if (reason && /credit balance/i.test(reason)) return 'Your Anthropic account is out of credit. Top it up and try again.';
  if (status === 429) return 'Anthropic is limiting requests on your account. Wait a minute and try again.';
  if (status === 529 || status >= 500) return 'Claude is busy right now. Try again in a minute.';
  return reason ?? `Anthropic refused the request (${status}).`;
}

/** One question to Claude, answered as JSON in the shape asked for. Check the shape before trusting it. */
export async function askClaude(key: string, { system, user, schema, signal }: Ask): Promise<{ json: unknown; usd: number }> {
  const abort = new AbortController();
  const stop = () => abort.abort();
  signal?.addEventListener('abort', stop);
  let silence = setTimeout(stop, SILENCE_MS);
  const heard = () => {
    clearTimeout(silence);
    silence = setTimeout(stop, SILENCE_MS);
  };
  const stream = claudeStream();
  try {
    if (signal?.aborted) stop();
    const response = await streamingFetch(`${API}/messages`, {
      method: 'POST',
      // If a safety check declines the story, the API retries it on another Claude model in the same call.
      headers: { ...headers(key), 'anthropic-beta': 'server-side-fallback-2026-07-01' },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 64_000,
        stream: true,
        fallbacks: 'default',
        output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
        system,
        messages: [{ role: 'user', content: user }],
      }),
      signal: abort.signal,
    });
    if (!response.ok) throw new ProviderError(refusal(response.status, await response.json().catch(() => null)), response.status);
    const reader = response.body?.getReader();
    if (!reader) throw new ProviderError('Claude sent nothing back. Try again.', null);
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      heard();
      stream.push(decoder.decode(value, { stream: true }));
    }
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    throw new ProviderError(signal?.aborted ? 'Stopped.' : 'The connection to Claude dropped. Try again.', null);
  } finally {
    clearTimeout(silence);
    signal?.removeEventListener('abort', stop);
  }

  const reply = stream.result();
  if (reply.error) throw new ProviderError(`Claude stopped: ${reply.error}`, null);
  if (!reply.finished) throw new ProviderError('The connection to Claude dropped. Try again.', null);
  if (reply.stopReason === 'refusal') throw new ProviderError('Claude declined to write this. Try changing the idea.', null);
  const json = reply.stopReason === 'end_turn' ? replyJson(reply.texts) : undefined;
  if (json === undefined) throw new ProviderError('Claude’s answer came back incomplete. Try again.', null);
  return { json, usd: (reply.inputTokens * PRICE.input + reply.outputTokens * PRICE.output) / 1_000_000 };
}
