/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';

import type { Tier, VideoModel } from '../api/schema.ts';
import { boardEstimate, choiceFor, groundFor, openingFromSheetPrompt, panelsFor, partsShown, posterPrompt, sheetLayout, sheetPrompt, sheetVideoPrompt, shotWords, stillPrompt } from './board.ts';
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

test('a take becomes a near-square grid of timed panels in a shape the picture model draws', () => {
  assert.deepEqual([4, 5, 8, 10, 15].map(panelsFor), [6, 8, 9, 12, 16]);
  const wide = sheetLayout(10, '16:9');
  assert.deepEqual([wide.panels, wide.columns, wide.rows, wide.ratio, wide.panel], [12, 3, 4, '1:1', '16:9']);
  assert.deepEqual(wide.times.slice(0, 3), [0, 0.8, 1.7]);
  assert.equal(wide.times.at(-1), 9.2);
  const upright = sheetLayout(10, '9:16');
  assert.deepEqual([upright.columns, upright.rows], [6, 2]);
  assert.ok(['4:3', '3:2', '5:4'].includes(upright.ratio));
  assert.equal(sheetLayout(5, '16:9').panels % sheetLayout(5, '16:9').columns, 0);
});

test('a sheet is told the whole take, panel by panel, with which picture is which', () => {
  const layout = sheetLayout(7, '16:9');
  const words = sheetPrompt(story, first!, [{ ref: 'meera', name: 'Meera', kind: 'person' }, { name: '', kind: 'before' }], layout);
  assert.match(words, /one continuous 7-second take shown as 9 panels, 3 rows of 3/);
  assert.match(words, /"01 0\.0s", "02 0\.8s" and so on to "09 6\.2s"/);
  assert.match(words, /Framing: Close shot\.\nWhere everyone is at the start: Meera on the right, facing left\.\nLight: Firelight from below\.\nWhat happens, from panel 1 to panel 9: She lifts the lid/);
  assert.match(words, /image 1 is Meera; image 2 is the storyboard of the shot just before this one/);
  assert.match(words, /its last panel leads into panel 1 here/);
  assert.doesNotMatch(words, /cotton sari/);
  assert.match(words, /no cuts/);
});

test('the video prompt puts the sheet first and names the faces after it', () => {
  const layout = sheetLayout(8, '16:9');
  const words = sheetVideoPrompt('She lifts the lid.', layout, 8, [{ name: 'Meera' }, { name: 'Ravi' }]);
  assert.match(words, /^Image 1 is the storyboard of this shot\. Film it as one continuous 8-second take that moves through its 9 panels in order/);
  assert.match(words, /She lifts the lid\.\nImages 2 to 3: image 2 is Meera; image 3 is Ravi\./);
  assert.doesNotMatch(sheetVideoPrompt('x', layout, 8), /Images? 2/);
  assert.equal(shotWords(words), 'She lifts the lid.');
  assert.equal(shotWords(sheetVideoPrompt(words, layout, 10, [{ name: 'Meera' }])), 'She lifts the lid.', 'even when it was wrapped twice');
  assert.equal(shotWords('She lifts the lid.\nCamera: still.'), 'She lifts the lid.\nCamera: still.');
  assert.match(openingFromSheetPrompt(), /Draw panel 1 alone/);
});

test('with a sheet, a model that follows pictures is chosen over the director’s frame-only one, unless picked', () => {
  const sheeted = { ...first!, shot: { ...first!.shot, sheet: 'sheet-a' } };
  const usual = tier('blockbuster', 'google/veo-3.1');
  const indie = tier('indie', 'alibaba/wan-3.0');
  const all = [model('google/veo-3.1'), model('alibaba/wan-3.0', { frame_positions: ['first_frame', 'last_frame'] }), model('meta/muse-video-2', { frame_positions: [], picture_as_reference: true })];
  assert.equal(choiceFor(all, usual, [usual, indie], sheeted, '16:9')!.model, 'alibaba/wan-3.0');
  assert.equal(choiceFor(all, usual, [usual, indie], sheeted, '16:9', { model: 'google/veo-3.1' })!.model, 'google/veo-3.1');
  assert.equal(choiceFor(all, usual, [usual, indie], sheeted, '16:9', { model: 'meta/muse-video-2' })!.model, 'meta/muse-video-2');
  // Without a sheet, nothing changes: the director's model, and only models that start on a frame.
  assert.equal(choiceFor(all, usual, [usual, indie], first!, '16:9')!.model, 'google/veo-3.1');
  assert.equal(choiceFor(all, usual, [usual, indie], first!, '16:9', { model: 'meta/muse-video-2' })!.model, 'google/veo-3.1');
});

test('sheets can cost more than other pictures in the estimate', () => {
  assert.ok(boardEstimate(2, 0.04, 0.06) > boardEstimate(2, 0.04));
});
