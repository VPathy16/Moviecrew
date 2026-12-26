/**
 * Reads a streamed Claude reply. Pure (claudeStream.test.ts): bytes arrive
 * in any pieces, so lines are held until they are whole.
 */

type Usage = { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
type Event = {
  type?: string;
  index?: number;
  message?: { usage?: Usage; model?: string };
  content_block?: { type?: string; text?: string };
  delta?: { type?: string; text?: string; stop_reason?: string | null };
  usage?: Usage;
  error?: { type?: string; message?: string };
};

export type ClaudeReply = { texts: string[]; stopReason: string | null; inputTokens: number; outputTokens: number; error: string | null };

export function claudeStream() {
  let pending = '';
  let finished = false;
  const blocks = new Map<number, string>();
  const reply: ClaudeReply = { texts: [], stopReason: null, inputTokens: 0, outputTokens: 0, error: null };

  const count = (usage: Usage | undefined) => {
    if (!usage) return;
    if (usage.input_tokens != null) {
      reply.inputTokens = usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
    }
    if (usage.output_tokens != null) reply.outputTokens = usage.output_tokens;
  };

  const take = (event: Event) => {
    if (event.type === 'message_start') count(event.message?.usage);
    else if (event.type === 'content_block_start' && event.content_block?.type === 'text') blocks.set(event.index ?? 0, event.content_block.text ?? '');
    else if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
      blocks.set(event.index ?? 0, (blocks.get(event.index ?? 0) ?? '') + (event.delta.text ?? ''));
    } else if (event.type === 'message_delta') {
      count(event.usage);
      reply.stopReason = event.delta?.stop_reason ?? reply.stopReason;
    } else if (event.type === 'message_stop') finished = true;
    else if (event.type === 'error') reply.error = event.error?.message ?? 'Claude stopped with an error.';
  };

  return {
    push(chunk: string) {
      pending += chunk;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        try {
          take(JSON.parse(line.slice(5)) as Event);
        } catch {
          // A line that isn't JSON carries nothing we use.
        }
      }
    },
    /** The reply so far; `finished` says whether the stream reached its proper end. */
    result: () => ({ ...reply, texts: [...blocks.entries()].sort((a, b) => a[0] - b[0]).map(([, t]) => t), finished }),
  };
}

/** The same for OpenRouter's chat stream, which carries Claude's words in `choices` and the bill in `usage`. */
export function chatStream() {
  type Chunk = {
    choices?: { delta?: { content?: string | null }; finish_reason?: string | null }[];
    usage?: { cost?: number | null } | null;
    error?: { message?: string };
  };
  let pending = '';
  let finished = false;
  const reply = { text: '', stopReason: null as string | null, cost: null as number | null, error: null as string | null };
  return {
    push(chunk: string) {
      pending += chunk;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') {
          finished = true;
          continue;
        }
        try {
          const part = JSON.parse(data) as Chunk;
          reply.text += part.choices?.[0]?.delta?.content ?? '';
          reply.stopReason = part.choices?.[0]?.finish_reason ?? reply.stopReason;
          reply.cost = part.usage?.cost ?? reply.cost;
          if (part.error) reply.error = part.error.message ?? 'Claude stopped with an error.';
        } catch {
          // A line that isn't JSON carries nothing we use.
        }
      }
    },
    result: () => ({ ...reply, finished }),
  };
}

/** The JSON in a reply: its last text, or all of it joined when a second model carried on part-way. */
export function replyJson(texts: readonly string[]): unknown {
  for (const candidate of [texts.at(-1) ?? '', texts.join('')]) {
    try {
      return JSON.parse(candidate);
    } catch {
      // Try the next reading.
    }
  }
  return undefined;
}
