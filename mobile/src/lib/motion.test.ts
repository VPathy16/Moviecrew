/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { VideoModel } from '../api/schema.ts';

import { motionFrame, motionModels, motionPrompt, motionSeconds, nearestRatio, swapModels, swapPrompt } from './motion.ts';

const model = (id: string, durations: number[]) => ({ id, durations }) as VideoModel;
const all = [
  model('google/veo-3.1', [4, 6, 8]), model('google/gemini-omni-1.1-flash', [3, 5, 10]), model('google/gemini-omni-1.2-flash', [3, 5, 10, 15]),
  model('alibaba/wan-3.0', [2, 5, 15]), model('alibaba/happywan', [2, 5, 15]),
];
const ids = (o: { hosted: boolean; seconds: number }) => motionModels(all, o).map((m) => m.id);

test('a video that is only on the phone goes to models that take it in the request', () => {
  assert.deepEqual(ids({ hosted: false, seconds: 5.2 }), ['google/gemini-omni-1.2-flash', 'google/gemini-omni-1.1-flash']);
  assert.deepEqual(ids({ hosted: false, seconds: 14.8 }), ['google/gemini-omni-1.2-flash']);
  assert.deepEqual(ids({ hosted: true, seconds: 5 })[0], 'alibaba/wan-3.0');
  assert.deepEqual(ids({ hosted: true, seconds: 9 }), []);
  assert.equal(motionSeconds(all[4]!, 5.4), 5);
});

test('the words come first and the copying rules always follow', () => {
  assert.match(motionPrompt(' On a rooftop at dusk '), /^On a rooftop at dusk\. Copy the reference video exactly/);
  assert.match(motionPrompt(''), /^Copy the reference video exactly/);
});

test('a swap names who to replace', () => {
  const wide = all.map((m) => ({ ...m, ratios: m.id.startsWith('google') ? ['16:9', '9:16'] : ['16:9', '1:1'] }));
  const able = (hosted: boolean, ratio: string) => swapModels(wide, { hosted, ratio }).map((m) => m.id);
  assert.deepEqual(able(true, '16:9'), ['alibaba/happywan', 'google/gemini-omni-1.2-flash', 'google/gemini-omni-1.1-flash']);
  assert.deepEqual(able(false, '16:9'), ['google/gemini-omni-1.2-flash', 'google/gemini-omni-1.1-flash']);
  assert.deepEqual(able(false, '1:1'), []);
  assert.match(swapPrompt(' the man in the long coat. '), /^Replace the man in the long coat with the person/);
  assert.match(swapPrompt(''), /^Replace the person with/);
});

test('a recording keeps its shape', () => {
  assert.equal(nearestRatio(1080, 1920), '9:16');
  assert.equal(nearestRatio(3840, 2160), '16:9');
  assert.equal(nearestRatio(1440, 1920), '3:4');
  assert.deepEqual(motionFrame('9:16'), { width: 720, height: 1280, videoBitrate: 3_000_000 });
});
