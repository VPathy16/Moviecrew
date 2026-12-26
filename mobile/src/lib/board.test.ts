/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';

import type { Tier, VideoModel } from '../api/schema.ts';
import { boardEstimate, choiceFor, groundFor, partsShown, posterPrompt, stillPrompt } from './board.ts';
import { plannedShots, storyParts, type Story } from './story.ts';

const shot = (id: string, line = '') => ({
  id, summary: id, framing: 'Close shot', staging: 'Meera on the right, facing left', camera: 'holds still', light: 'Firelight from below', prompt: 'She lifts the lid off the pot.', character_ids: ['meera'], object_ids: ['pot'], seconds: 7, line, speaker_id: line ? 'meera' : '', sound: 'rain', continues: false, ending: '',
});
const story: Story = {
  title: 'Tea', look: 'Soft grain', cost_usd: 0,
  characters: [{ id: 'meera', name: 'Meera', description: 'Sixty, green cotton sari' }, { id: 'ravi', name: 'Ravi', description: 'Twenty, white shirt' }],
  locations: [{ id: 'stall', name: 'The stall', description: 'A tin-roofed tea stall' }],
  objects: [{ id: 'pot', name: 'The pot', description: 'A dented steel pot' }],
  scenes: [{ id: 's1', title: 'Night', summary: 'Meera makes tea', setting: 'Night, rain', location_id: 'stall', character_ids: ['meera'], seconds: 14, shots: [shot('a'), shot('b', 'Who is there?')] }],
};
const [first, second] = plannedShots(story);

test('a still is told what it shows and which picture is which', () => {
  const words = stillPrompt(story, first!, [{ name: 'Meera', kind: 'person' }, { name: 'The stall', kind: 'place' }, { name: '', kind: 'before' }]);
  assert.match(words, /Framing: Close shot\.\nPositions: Meera on the right, facing left\.\nLight: Firelight from below\.\n[^\n]*She lifts the lid[\s\S]*Meera: Sixty, green cotton sari\.[\s\S]*The pot: A dented steel pot\.[\s\S]*Night, rain\.\nSoft grain\./);
  // A part whose picture goes along isn't described again.
  assert.doesNotMatch(stillPrompt(story, first!, [{ ref: 'meera', name: 'Meera', kind: 'person' }]), /cotton sari/);
  assert.match(words, /image 1 is Meera; image 2 is the place, The stall; image 3 is the frame just before this one/);
  assert.doesNotMatch(words, /Ravi/);
  assert.doesNotMatch(stillPrompt(story, first!, []), /Reference images/);
  assert.deepEqual(partsShown(storyParts(story, first)).map((p) => p.ref), ['meera', 'stall', 'pot']);
});

test('poster figures never wear the colour they are cut from', () => {
  assert.equal(groundFor(['Sixty, green cotton sari']), 'magenta');
  assert.equal(groundFor(['White shirt', 'Red coat']), 'green');
  const words = posterPrompt(story, [{ name: 'Ravi', look: 'White shirt' }], 'green', 1);
  assert.match(words, /Ravi, from the chest up[\s\S]*image 1 is Ravi[\s\S]*#00FF00/);
});

const model = (id: string, extra: Partial<VideoModel> = {}): VideoModel => ({
  id, name: id, duration_max: 8, durations: [4, 6, 8], ratios: ['16:9'], resolutions: ['720p', '1080p'], audio: true, frame_positions: ['first_frame'], picture_as_reference: false, from_text: true, audio_always: false, ...extra,
});
const tier = (id: string, name: string): Tier => ({ id, label: id, model: name, resolution: '1080p', audio: false, usd_per_second: 0.1, price_is_live: false });

test('a still becomes video with the director’s model, or the nearest that can start on it', () => {
  const usual = tier('studio', 'usual');
  assert.deepEqual(choiceFor([model('other'), model('usual')], usual, [usual], first!, '16:9'), { model: 'usual', duration_s: 8, aspect_ratio: '16:9', resolution: '1080p', audio: false });
  assert.equal(choiceFor([model('usual')], usual, [usual], second!, '16:9')!.audio, true);
  assert.equal(choiceFor([model('usual', { frame_positions: [] }), model('spare')], usual, [usual, tier('indie', 'spare')], first!, '16:9')!.model, 'spare');
  assert.equal(choiceFor([model('usual')], usual, [usual], first!, '9:16'), null);
});

test('what the person picked wins while the model can do it', () => {
  const usual = tier('studio', 'usual');
  const all = [model('usual'), model('mine', { durations: [5, 10] })];
  assert.deepEqual(choiceFor(all, usual, [usual], second!, '16:9', { model: 'mine', resolution: '720p', seconds: 10, audio: false }), { model: 'mine', duration_s: 10, aspect_ratio: '16:9', resolution: '720p', audio: false });
  const kept = choiceFor(all, usual, [usual], first!, '16:9', { model: 'gone', resolution: '4k', seconds: 5 })!;
  assert.deepEqual([kept.model, kept.duration_s, kept.resolution], ['usual', 8, '1080p']);
});

test('the price of seeing an idea grows with its length, then stops at one stretch', () => {
  assert.equal(boardEstimate(2, 0.04), 1.1);
  assert.ok(boardEstimate(1, 0.04) < boardEstimate(2, 0.04));
  assert.equal(boardEstimate(30, 0.04), boardEstimate(120, 0.04));
});
