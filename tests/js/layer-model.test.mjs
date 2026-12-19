import { test } from 'node:test';
import assert from 'node:assert/strict';

import * as L from '../../moviecrew/portal/static/edit/layer-model.js';

const R24 = { num: 24, den: 1 };

function clip(id, media, sourceIn, sourceOut) {
  return { id, takes: [{ media_id: media, source_in: sourceIn, source_out: sourceOut }], active: 0, mute: false, gain_db: 0 };
}

function layer(id, anchor, offset, length, extra = {}) {
  return { id, media_id: `m-${id}`, source_in: 0, source_out: length, anchor_id: anchor, offset, gain_db: 0, fade_in: 0, fade_out: 0, mute: false, ...extra };
}

function seq(lanes = []) {
  // a: 48 frames starting at 0, b: 24 frames starting at 48 (b's take starts 10 frames into its media)
  return { version: 2, rate: R24, canvas: { aspect_ratio: '16:9', fit: 'contain', resolution: '720p' }, primary: [clip('a', 'ma', 0, 48), clip('b', 'mb', 10, 34)], lanes };
}

test('placedLayers follows the shot it is anchored to and ignores sound lanes', () => {
  const film = seq([
    { id: 'music', kind: 'music', name: 'Music', clips: [layer('s', null, 0, 10)] },
    { id: 'v1', kind: 'video', name: 'AI 1', clips: [layer('x', 'b', 4, 12)] },
  ]);
  const placed = L.placedLayers(film);
  assert.equal(placed.length, 1);
  assert.equal(placed[0].start, 52);
  assert.equal(placed[0].length, 12);
});

test('the top visible lane wins, hidden layers are skipped', () => {
  const film = seq([
    { id: 'v1', kind: 'video', name: 'AI 1', clips: [layer('low', 'a', 0, 30)] },
    { id: 'v2', kind: 'video', name: 'AI 2', clips: [layer('high', 'a', 10, 10)] },
  ]);
  assert.equal(L.topLayerAt(film, 5).clip.id, 'low');
  assert.equal(L.topLayerAt(film, 12).clip.id, 'high');
  assert.equal(L.topLayerAt(film, 20).clip.id, 'low');
  assert.equal(L.topLayerAt(film, 30), null);
  film.lanes[1].clips[0].mute = true;
  assert.equal(L.topLayerAt(film, 12).clip.id, 'low');
});

test('opacity follows the dissolves the way the export fades alpha', () => {
  const entry = { clip: layer('x', 'a', 0, 24, { fade_in: 6, fade_out: 6 }), start: 12, length: 24 };
  assert.equal(L.layerOpacity(entry, 11), 0);
  assert.equal(L.layerOpacity(entry, 12), 0);
  assert.ok(Math.abs(L.layerOpacity(entry, 13) - 1 / 6) < 1e-9);
  assert.equal(L.layerOpacity(entry, 20), 1);
  assert.equal(L.layerOpacity(entry, 30), 1);
  assert.ok(Math.abs(L.layerOpacity(entry, 35) - 1 / 6) < 1e-9);
  assert.equal(L.layerOpacity(entry, 36), 0);
});

test('a range stays inside the shot it starts in', () => {
  const film = seq();
  const range = L.rangeInShot(film, 40, 60);
  assert.equal(range.shot.id, 'a');
  assert.deepEqual([range.start, range.end, range.length], [40, 48, 8]);
  assert.equal(L.rangeInShot(film, 100, 120), null);
  // reversed marks and a zero-length range still hold one frame
  assert.deepEqual([L.rangeInShot(film, 20, 10).start, L.rangeInShot(film, 20, 10).end], [10, 20]);
  assert.equal(L.rangeInShot(film, 5, 5).length, 1);
});

test('sourceRange maps a timeline range to the take, in frames and seconds', () => {
  const film = seq();
  const range = L.rangeInShot(film, 54, 66);
  const source = L.sourceRange(range, R24);
  assert.equal(source.mediaId, 'mb');
  assert.deepEqual([source.sourceIn, source.sourceOut], [16, 28]);
  assert.ok(Math.abs(source.startS - 16 / 24) < 1e-9);
  assert.ok(Math.abs(source.endS - 28 / 24) < 1e-9);
});

test('placing a layer reuses a lane with room and adds one when every lane is busy', () => {
  let film = seq();
  const range = L.rangeInShot(film, 10, 34);
  let commands = L.placeLayerCommands(film, { range, mediaId: 'job1', frames: 30, laneId: 'v1', clipId: 'c1' });
  assert.equal(commands[0].op, 'add_lane');
  assert.equal(commands[0].lane.kind, 'video');
  assert.equal(commands[0].lane.name, 'AI 1');
  const placed = commands[1].clip;
  assert.equal(placed.anchor_id, 'a');
  assert.equal(placed.offset, 10);
  assert.equal(placed.source_out, 24, 'never longer than the range it was made for');
  assert.equal(placed.fade_in, L.DEFAULT_DISSOLVE);

  film = seq([{ id: 'v1', kind: 'video', name: 'AI 1', clips: [{ ...placed }] }]);
  // Overlapping: a new lane on top.
  commands = L.placeLayerCommands(film, { range: L.rangeInShot(film, 20, 30), mediaId: 'job2', frames: 10, laneId: 'v2', clipId: 'c2' });
  assert.equal(commands[0].op, 'add_lane');
  assert.equal(commands[0].lane.name, 'AI 2');
  // Clear of it: the same lane.
  commands = L.placeLayerCommands(film, { range: L.rangeInShot(film, 50, 60), mediaId: 'job3', frames: 10, laneId: 'v3', clipId: 'c3' });
  assert.equal(commands.length, 1);
  assert.equal(commands[0].lane_id, 'v1');
  assert.equal(commands[0].clip.anchor_id, 'b');
  assert.equal(commands[0].clip.offset, 2);
});

test('a short layer gets a dissolve no longer than half of it', () => {
  const film = seq();
  const commands = L.placeLayerCommands(film, { range: L.rangeInShot(film, 0, 5), mediaId: 'j', frames: 5, laneId: 'v', clipId: 'c' });
  assert.equal(commands[1].clip.fade_in, 2);
  assert.equal(commands[1].clip.fade_out, 2);
});

test('deleting a shot removes its layers only', () => {
  const film = seq([{ id: 'v1', kind: 'video', name: 'AI 1', clips: [layer('x', 'a', 0, 10), layer('y', 'b', 0, 10)] }]);
  assert.deepEqual(L.layersOfShotCommands(film, 'a'), [{ op: 'remove_lane_clip', lane_clip_id: 'x' }]);
});

test('priceFor applies the per-job minimum and is free offline', () => {
  assert.equal(L.priceFor({ paid: true, usd_per_second: 0.28, usd_minimum: 0.56 }, 1), 0.56);
  assert.ok(Math.abs(L.priceFor({ paid: true, usd_per_second: 0.28, usd_minimum: 0.56 }, 5) - 1.4) < 1e-9);
  assert.equal(L.priceFor({ paid: false, usd_per_second: 0 }, 5), 0);
});
