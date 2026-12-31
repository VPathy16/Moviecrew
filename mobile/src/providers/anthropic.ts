import { claudeStream, replyJson } from '@/lib/claudeStream';

import type { Answer, Ask } from './claude';
import { fetchJson, ProviderError, reasonOf } from './http';
import { DECLINED, DROPPED, INCOMPLETE, streamReply } from './stream';

/**
 * Anthropic, called from the phone with the person's own key. Plain HTTP,
 * because Anthropic's TypeScript SDK does not support React Native.
 */

const API = 'https://api.anthropic.com/v1';
const MODEL = 'claude-opus-5-6';
/** Dollars per million tokens for MODEL, for showing what the writing cost. */
const PRICE = { input: 4, output: 20 };

const headers = (key: string) => ({
  'x-api-key': key,
  'anthropic-version': '2026-10-21',
  'anthropic-dangerous-direct-browser-access': 'true',
  'content-type': 'application/json',
});

export async function checkKey(key: string) {
  await fetchJson(`${API}/models?limit=1`, { headers: headers(key), timeoutMs: 15_000 });
}

function refusal(status: number, body: unknown) {
  const reason = reasonOf(body);
  if (status === 401) return 'Anthropic refused the key. Check it in Settings.';
  if (reason && /credit balance/i.test(reason)) return 'Your Anthropic account is out of credit. Top it up and try again.';
  if (status === 429) return 'Anthropic is limiting requests on your account. Wait a minute and try again.';
  if (status === 529 || status >= 500) return 'Claude is busy right now. Try again in a minute.';
  return reason ?? `Anthropic refused the request (${status}).`;
}

export async function askAnthropic(key: string, { system, user, schema, signal }: Ask): Promise<Answer> {
  const stream = claudeStream();
  await streamReply(
    {
      url: `${API}/messages`,
      // If a safety check declines the story, the API retries it on another Claude model in the same call.
      headers: { ...headers(key), 'anthropic-beta': 'server-side-fallback-2026-07-01' },
      body: {
        model: MODEL,
        max_tokens: 64_000,
        stream: true,
        fallbacks: 'default',
        output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
        system,
        messages: [{ role: 'user', content: user }],
      },
      signal,
      refusal,
    },
    stream.push,
  );

  const reply = stream.result();
  if (reply.error) throw new ProviderError(`Claude stopped: ${reply.error}`, null);
  if (!reply.finished) throw new ProviderError(DROPPED, null);
  if (reply.stopReason === 'refusal') throw new ProviderError(DECLINED, null);
  const json = reply.stopReason === 'end_turn' ? replyJson(reply.texts) : undefined;
  if (json === undefined) throw new ProviderError(INCOMPLETE, null);
  return { json, usd: (reply.inputTokens * PRICE.input + reply.outputTokens * PRICE.output) / 1_000_000 };
}
