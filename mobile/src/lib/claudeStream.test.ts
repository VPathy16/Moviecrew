/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';

import { chatStream, claudeStream, replyJson } from './claudeStream.ts';

const line = (event: object) => `event: x\ndata: ${JSON.stringify(event)}\n\n`;
const wire =
  line({ type: 'message_start', message: { usage: { input_tokens: 100, output_tokens: 1 } } }) +
  line({ type: 'content_block_start', index: 0, content_block: { type: 'thinking' } }) +
  line({ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'x' } }) +
  line({ type: 'ping' }) +
  line({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }) +
  line({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '{"a":' } }) +
  line({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '"é"}' } }) +
  line({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 50 } }) +
  line({ type: 'message_stop' });

test('a reply reads the same however it is cut up', () => {
  for (const size of [1, 7, 10_000]) {
    const s = claudeStream();
    for (let i = 0; i < wire.length; i += size) s.push(wire.slice(i, i + size));
    const r = s.result();
    assert.deepEqual([r.texts, r.stopReason, r.inputTokens, r.outputTokens, r.finished], [['{"a":"é"}'], 'end_turn', 100, 50, true]);
    assert.deepEqual(replyJson(r.texts), { a: 'é' });
  }
});

test('a dropped stream and an error are told apart from a finished one', () => {
  const cut = claudeStream();
  cut.push(wire.slice(0, wire.length / 2));
  assert.equal(cut.result().finished, false);
  const bad = claudeStream();
  bad.push(line({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }));
  assert.equal(bad.result().error, 'Overloaded');
});

test('JSON carried on by a second model is joined', () => {
  assert.deepEqual(replyJson(['{"a":1,', '"b":2}']), { a: 1, b: 2 });
  assert.equal(replyJson(['{"a":']), undefined);
});

test('OpenRouter’s stream gives the words, the reason it ended and the bill', () => {
  const said = (delta: object, finish_reason: string | null = null) => `data: ${JSON.stringify({ choices: [{ delta, finish_reason }] })}\n\n`;
  const sent =
    ': OPENROUTER PROCESSING\n\n' + said({ role: 'assistant', content: '', reasoning: 'hm' }) + said({ content: '{"a":' }) + said({ content: '"é"}' }) + said({ content: '' }, 'stop') +
    `data: ${JSON.stringify({ choices: [], usage: { cost: 0.031 } })}\n\ndata: [DONE]\n\n`;
  for (const size of [1, 9, 10_000]) {
    const s = chatStream();
    for (let i = 0; i < sent.length; i += size) s.push(sent.slice(i, i + size));
    assert.deepEqual(s.result(), { text: '{"a":"é"}', stopReason: 'stop', cost: 0.031, error: null, finished: true });
  }
  const bad = chatStream();
  bad.push('data: {"error":{"message":"Overloaded"},"choices":[{"finish_reason":"error"}]}\n\n');
  assert.equal(bad.result().error, 'Overloaded');
  assert.equal(bad.result().finished, false);
});
