/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';

import { capableModels, defaultDuration, defaultModel, durationsFor, orderModels, pickRatio, pickResolution, sortResolutions } from './generate.ts';

const model = (id: string, extra: object = {}) => ({
  id, name: id, duration_max: 10, durations: [], ratios: ['16:9', '9:16'], resolutions: ['480p', '720p', '1080p'], audio: false,
  frame_positions: [], picture_as_reference: false, from_text: false, audio_always: false, ...extra,
});

const models = [
  model('text-only', { from_text: true }),
  model('first', { frame_positions: ['first_frame'] }),
  model('both', { frame_positions: ['first_frame', 'last_frame'], from_text: true }),
  model('ref', { picture_as_reference: true }),
];

test('each job gets only the models that can do it', () => {
  assert.deepEqual(capableModels(models, 'first').map((m) => m.id), ['text-only', 'both']);
  assert.deepEqual(capableModels(models, 'after').map((m) => m.id), ['first', 'both', 'ref']);
  assert.deepEqual(capableModels(models, 'before').map((m) => m.id), ['both']);
});

test('the director tier model is preferred when it can do the job', () => {
  assert.equal(defaultModel(models, 'both')?.id, 'both');
  assert.equal(defaultModel(models, 'missing')?.id, 'text-only');
  assert.equal(defaultModel([], 'x'), null);
});

test('durations, resolution and ratio fall back sensibly', () => {
  assert.deepEqual(durationsFor(model('m', { duration_max: 6 })), [4, 5, 6]);
  assert.deepEqual(durationsFor(model('m', { durations: [8, 4] })), [4, 8]);
  assert.equal(defaultDuration(model('m', { durations: [4, 8] })), 4);
  assert.equal(pickResolution(model('m'), '1080p'), '1080p');
  assert.equal(pickResolution(model('m', { resolutions: ['768p'] }), '1080p'), '768p');
  assert.equal(pickRatio(model('m', { ratios: ['16:9'] }), '9:16'), null);
});

test('a model that takes any length offers a short row of common ones', () => {
  const wide = { ...(null as never as object), durations: Array.from({ length: 44 }, (_, i) => i + 2), duration_max: 45 } as never;
  assert.deepEqual(durationsFor(wide), [3, 4, 5, 6, 8, 10, 12, 15]);
});

test('the film’s model leads the list, then the tiers, then the rest by name', () => {
  const m = (id: string, name: string) => ({ id, name }) as never;
  const ordered = orderModels([m('z', 'Zeta'), m('a', 'Alpha'), m('t2', 'Tier two'), m('t1', 'Tier one')], ['t1', 't2']);
  assert.deepEqual(ordered.map((x: { id: string }) => x.id), ['t1', 't2', 'a', 'z']);
});

test('resolutions run from least to most sharp', () => {
  assert.deepEqual(sortResolutions(['1080p', '4K', '480p', '720p', '1080p']), ['480p', '720p', '1080p', '4K']);
});
