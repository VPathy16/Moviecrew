import type { Keys } from '@/local/keys';

import { askAnthropic } from './anthropic';
import { ProviderError } from './http';
import { askOpenRouter } from './openrouter';

/** One question to Claude, answered as JSON of a shape. Nothing about the shape is promised: check it before trusting it. */
export type Ask = { system: string; user: string; schema: object; signal?: AbortSignal };
export type Answer = { json: unknown; usd: number };

/** Claude costs the same through either account, so one key is enough. A person's own Anthropic key is used when there is one. */
export function askClaude(keys: Pick<Keys, 'anthropic' | 'openrouter'>, question: Ask): Promise<Answer> {
  if (keys.anthropic) return askAnthropic(keys.anthropic, question);
  if (keys.openrouter) return askOpenRouter(keys.openrouter, question);
  throw new ProviderError('Connect OpenRouter in Settings so the crew can write.', null);
}
