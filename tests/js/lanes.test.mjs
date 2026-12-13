import { test } from 'node:test';
import assert from 'node:assert/strict';

import * as l from '../../moviecrew/portal/static/edit/lanes.js';

const R24 = { num: 24, den: 1 };

function clip(id, media, sourceIn, sourceOut) {
  return { id, takes: [{ media_id: media, source_in: sourceIn, source_out: sourceOut }], active: 0, mute: false, gain_db: 0 };
}

function laneClip(id, anchor, offset, sourceIn, sourceOut, extra = {}) {
  return { id, media_id: 's1', source_in: sourceIn, source_out: sourceOut, anchor_id: anchor, offset, gain_db: 0, fade_in: 0, fade_out: 0, mute: false, ...extra };
}

function seq(primary, lanes = []) {
  return { version: 2, rate: R24, canvas: { aspect_ratio: '16:9', fit: 'contain', resolution: '720p' }, primary, lanes };
}

// Storyline: a [0,24) b [24,36) c [36,66).
const primary = [clip('a', 'm1', 10, 34), clip('b', 'm2', 0, 12), clip('c', 'm1', 40, 70)];
const music = { id: 'L1', kind: 'music', name: 'Music', clips: [laneClip('x', 'b', 4, 0, 20), laneClip('y', null, 2, 0, 10)] };
const fx = { id: 'L2', kind: 'effects', name: 'Effects', clips: [] };
const film = seq(primary, [music, fx]);

let ids = 0;
const makeId = () => `id${++ids}`;

test('laneLayout places clips from anchor start plus offset, sorted by start', () => {
  const [row] = l.laneLayout(film);
  assert.deepEqual(row.items.map((i) => [i.clip.id, i.start, i.end]), [['y', 2, 12], ['x', 28, 48]]);
});

test('laneLayout applies drag overrides, including a move to another lane', () => {
  const rows = l.laneLayout(film, { x: { start: 50, laneId: 'L2' } });
  assert.deepEqual(rows[0].items.map((i) => i.clip.id), ['y']);
  assert.deepEqual(rows[1].items.map((i) => [i.clip.id, i.start, i.laneId]), [['x', 50, 'L2']]);
});

test('anchorFor connects to the clip under the frame, or the last clip past the end', () => {
  assert.deepEqual(l.anchorFor(film, 0), { anchor_id: 'a', offset: 0 });
  assert.deepEqual(l.anchorFor(film, 30), { anchor_id: 'b', offset: 6 });
  assert.deepEqual(l.anchorFor(film, 80), { anchor_id: 'c', offset: 44 });
  assert.deepEqual(l.anchorFor(seq([]), 7), { anchor_id: null, offset: 7 });
});

test('fitsInLane respects other clips and ignores the clip being moved', () => {
  assert.equal(l.fitsInLane(film, 'L1', 12, 16), true); // between y and x exactly
  assert.equal(l.fitsInLane(film, 'L1', 11, 16), false);
  assert.equal(l.fitsInLane(film, 'L1', 20, 20, 'x'), true);
  assert.equal(l.fitsInLane(film, 'L1', -1, 4), false);
});

test('connectCommands uses a free lane of the kind, else adds a new lane first', () => {
  const free = l.connectCommands(film, { mediaId: 's2', frames: 10, start: 13, makeId });
  assert.equal(free.commands.length, 1);
  assert.equal(free.commands[0].op, 'add_lane_clip');
  assert.equal(free.commands[0].lane_id, 'L1');
  assert.deepEqual([free.commands[0].clip.anchor_id, free.commands[0].clip.offset], ['a', 13]);

  const busy = l.connectCommands(film, { mediaId: 's2', frames: 30, start: 0, makeId });
  // Music is busy at 0-30, so the next audio lane (Effects) takes it.
  assert.equal(busy.commands[0].lane_id, 'L2');

  const none = l.connectCommands(seq(primary, [music]), { mediaId: 's2', frames: 30, start: 0, makeId });
  assert.equal(none.commands[0].op, 'add_lane');
  assert.equal(none.commands[0].lane.kind, 'music');
  assert.equal(none.commands[0].lane.name, 'Music 2');
  assert.equal(none.commands[1].lane_id, none.commands[0].lane.id);
});

test('connectCommands honours a lane chosen by a drop when it has room', () => {
  const plan = l.connectCommands(film, { mediaId: 's2', frames: 5, start: 40, laneId: 'L2', makeId });
  assert.equal(plan.commands[0].lane_id, 'L2');
});

test('laneTrim keeps the end fixed on a head trim and stays in bounds', () => {
  const c = laneClip('x', 'b', 4, 10, 20);
  assert.deepEqual(l.laneTrim(c, 28, 'in', 3, 100), { source_in: 13, source_out: 20, start: 31 });
  assert.deepEqual(l.laneTrim(c, 28, 'in', -50, 100), { source_in: 0, source_out: 20, start: 18 });
  assert.deepEqual(l.laneTrim(c, 5, 'in', -50, 100), { source_in: 5, source_out: 20, start: 0 });
  assert.deepEqual(l.laneTrim(c, 28, 'in', 50, 100), { source_in: 19, source_out: 20, start: 37 });
  assert.deepEqual(l.laneTrim(c, 28, 'out', 500, 30), { source_in: 10, source_out: 30, start: 28 });
  assert.deepEqual(l.laneTrim(c, 28, 'out', -50, 30), { source_in: 10, source_out: 11, start: 28 });
});

test('placeLaneClipCommands re-connects to the clip under the new start in one revision', () => {
  const commands = l.placeLaneClipCommands(film, 'x', { start: 40, laneId: 'L2' });
  assert.deepEqual(commands[0], { op: 'remove_lane_clip', lane_clip_id: 'x' });
  assert.equal(commands[1].op, 'add_lane_clip');
  assert.equal(commands[1].lane_id, 'L2');
  assert.deepEqual([commands[1].clip.anchor_id, commands[1].clip.offset, commands[1].clip.id], ['c', 4, 'x']);
  assert.equal(l.placeLaneClipCommands(film, 'x', { start: 28 }), null);
  assert.equal(l.placeLaneClipCommands(film, 'missing', { start: 1 }), null);
});

test('placeLaneClipCommands shrinks fades that no longer fit', () => {
  const faded = seq(primary, [{ ...music, clips: [laneClip('f', 'a', 0, 0, 20, { fade_in: 8, fade_out: 8 })] }]);
  const [, add] = l.placeLaneClipCommands(faded, 'f', { start: 0, source_in: 0, source_out: 10 });
  assert.equal(add.clip.fade_in + add.clip.fade_out <= 10, true);
  assert.equal(add.clip.fade_in, 8);
  assert.equal(add.clip.fade_out, 2);
});

test('snapping picks the nearest point within tolerance, by head or tail', () => {
  const points = l.snapPoints(film, { playhead: 50, exclude: 'x' });
  assert.deepEqual(points, [0, 2, 12, 24, 36, 50, 66]);
  assert.equal(l.snap(23, points, 2), 24);
  assert.equal(l.snap(30, points, 2), 30);
  assert.equal(l.snapMove(25, 10, points, 2), 24); // head snaps to 24
  assert.equal(l.snapMove(27, 10, points, 2), 26); // tail 37 snaps to 36
});

test('fadeGain ramps in and out and is 1 in the middle', () => {
  const c = laneClip('f', null, 0, 0, 10, { fade_in: 4, fade_out: 2 });
  assert.ok(l.fadeGain(c, 0) > 0 && l.fadeGain(c, 0) < 0.25);
  assert.equal(l.fadeGain(c, 5), 1);
  assert.ok(l.fadeGain(c, 9) < 0.5);
  assert.equal(l.fadeGain(c, 10), 0);
  assert.equal(l.fadeGain(c, -1), 0);
});

test('nextLaneName and laneMediaIds', () => {
  assert.equal(l.nextLaneName(film, 'music'), 'Music 2');
  assert.equal(l.nextLaneName(film, 'dialogue'), 'Dialogue');
  assert.deepEqual(l.laneMediaIds(film), ['s1']);
});
