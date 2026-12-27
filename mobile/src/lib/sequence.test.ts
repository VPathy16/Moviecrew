/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { apply, applyAll, canvasResolution, EditError, emptySequence, newClip, placementCommands, wholeRemakes } from './sequence.ts';

const three = () =>
  applyAll(emptySequence(), [
    { op: 'insert_clip', clip: newClip('a', 'm1', 0, 48), index: 0 },
    { op: 'insert_clip', clip: newClip('b', 'm2', 0, 96), index: 1 },
    { op: 'insert_clip', clip: newClip('c', 'm3', 0, 24), index: 2 },
  ]);
const ids = (s: ReturnType<typeof three>) => s.primary.map((c) => c.id).join('');

test('insert, move and remove keep the row gapless and ordered', () => {
  const s = three();
  assert.equal(ids(s), 'abc');
  assert.equal(ids(apply(s, { op: 'move_clip', clip_id: 'c', index: 0 })), 'cab');
  assert.equal(ids(apply(s, { op: 'move_clip', clip_id: 'a', index: 9 })), 'bca');
  assert.equal(ids(apply(s, { op: 'remove_clip', clip_id: 'b' })), 'ac');
  assert.throws(() => apply(s, { op: 'remove_clip', clip_id: 'x' }), EditError);
  assert.throws(() => apply(s, { op: 'insert_clip', clip: newClip('a', 'm9', 0, 5), index: 0 }), /already/);
});

test('trims stay inside the media and keep a frame', () => {
  const s = three();
  const t = apply(s, { op: 'trim_clip', clip_id: 'b', source_in: 10, source_out: 80 }, { m2: 96 });
  assert.deepEqual(t.primary[1]!.takes[0], { media_id: 'm2', source_in: 10, source_out: 80 });
  assert.throws(() => apply(s, { op: 'trim_clip', clip_id: 'b', source_in: 0, source_out: 120 }, { m2: 96 }), /past the end/);
  assert.throws(() => apply(s, { op: 'trim_clip', clip_id: 'b', source_in: 30, source_out: 30 }), /at least one frame/);
  assert.equal(s.primary[1]!.takes[0]!.source_in, 0, 'the original is untouched');
});

test('canvas changes are checked', () => {
  const s = apply(emptySequence(), { op: 'set_canvas', aspect_ratio: '9:16', fit: 'cover', resolution: '1080p' });
  assert.deepEqual(s.canvas, { aspect_ratio: '9:16', fit: 'cover', resolution: '1080p' });
  assert.throws(() => apply(s, { op: 'set_canvas', aspect_ratio: '7:5', fit: 'cover', resolution: '720p' }), EditError);
});

test('placing a finished video drops the shared joining frame', () => {
  const s = three();
  const clip = newClip('n', 'm4', 0, 48);
  const after = applyAll(s, placementCommands(s, { mode: 'after', clip_id: 'a' }, clip));
  assert.equal(ids(after), 'anbc');
  assert.deepEqual(after.primary[1]!.takes[0], { media_id: 'm4', source_in: 1, source_out: 48 });
  const before = applyAll(s, placementCommands(s, { mode: 'before', clip_id: 'c' }, clip));
  assert.equal(ids(before), 'abnc');
  assert.deepEqual(before.primary[2]!.takes[0], { media_id: 'm4', source_in: 0, source_out: 47 });
  assert.equal(ids(applyAll(s, placementCommands(s, { mode: 'after', clip_id: 'gone' }, clip))), 'abcn');
});

test('the first clip sets the canvas to its shape', () => {
  const s = emptySequence();
  const placed = applyAll(s, placementCommands(s, { mode: 'append', clip_id: '' }, newClip('n', 'm', 0, 24), { aspect_ratio: '9:16', resolution: '1080p' }));
  assert.equal(placed.canvas.aspect_ratio, '9:16');
  assert.equal(placed.primary.length, 1);
});

test('shots sharper than 1080p edit on a 1080p canvas', () => {
  assert.equal(canvasResolution('720p'), '720p');
  assert.equal(canvasResolution('4K'), '1080p');
  assert.equal(canvasResolution('1440p'), '1080p');
  assert.equal(canvasResolution('360p'), '480p');
});

test('a replaced person is a new take with the same trim, and the old take stays', () => {
  const seq = apply(emptySequence(), { op: 'insert_clip', clip: newClip('a', 'm1', 10, 100), index: 0 });
  const placed = applyAll(seq, placementCommands(seq, { mode: 'take', clip_id: 'a' }, newClip('gen-x', 'm2', 0, 96)), { m1: 120, m2: 96 });
  assert.deepEqual(placed.primary[0]!.takes, [{ media_id: 'm1', source_in: 10, source_out: 100 }, { media_id: 'm2', source_in: 10, source_out: 96 }]);
  assert.equal(placed.primary[0]!.active, 1);
  assert.equal(apply(placed, { op: 'set_take', clip_id: 'a', active: 0 }).primary[0]!.active, 0);
  assert.throws(() => apply(placed, { op: 'set_take', clip_id: 'a', active: 2 }));
  // If the clip was deleted meanwhile, what was paid for still lands.
  assert.equal(applyAll(placed, placementCommands(placed, { mode: 'take', clip_id: 'gone' }, newClip('gen-y', 'm3', 0, 50))).primary.length, 2);
});

test('a take made from the trimmed part alone is kept whole', () => {
  const seq = apply(emptySequence(), { op: 'insert_clip', clip: newClip('a', 'own', 240, 480), index: 0 });
  const placed = applyAll(seq, placementCommands(seq, { mode: 'take', clip_id: 'a', whole: true }, newClip('gen-x', 'm2', 0, 239)), { own: 2400, m2: 239 });
  assert.deepEqual(placed.primary[0]!.takes[1], { media_id: 'm2', source_in: 0, source_out: 239 });
});

test('a shot made again keeps the length it was made at', () => {
  const seq = apply(emptySequence(), { op: 'insert_clip', clip: newClip('a', 'm1', 0, 120), index: 0 });
  const media = { m1: 120, m2: 240 };
  const land = (whole: boolean) => applyAll(seq, placementCommands(seq, { mode: 'take', clip_id: 'a', ...(whole ? { whole } : {}) }, newClip('gen-x', 'm2', 0, 240)), media);
  const right = { media_id: 'm2', source_in: 0, source_out: 240 };
  assert.deepEqual(land(true).primary[0]!.takes[1], right);

  // Films from before that was so are mended once.
  const cut = land(false);
  const remade = new Set(['m2']);
  assert.equal(cut.primary[0]!.takes[1]!.source_out, 120);
  assert.deepEqual(wholeRemakes(cut, remade, media), land(true));
  assert.equal(wholeRemakes(cut, new Set(), media), cut, 'a replaced person keeps the trim');
  const trimmed = apply(cut, { op: 'trim_clip', clip_id: 'a', source_in: 12, source_out: 90 }, media);
  assert.equal(wholeRemakes(trimmed, remade, media), trimmed, 'a trim made since stays');
  const split = apply(cut, { op: 'split_clip', clip_id: 'a', at: 60, new_id: 'b' }, media);
  assert.equal(wholeRemakes(split, remade, media), split, 'so does a split');
});

test('a clip splits at the playhead with nothing lost', () => {
  let s = apply(emptySequence(), { op: 'insert_clip', clip: newClip('a', 'm1', 10, 100), index: 0 });
  s = apply(s, { op: 'add_take', clip_id: 'a', media_id: 'm2', whole: true }, { m2: 30 });
  s = apply(s, { op: 'set_take', clip_id: 'a', active: 0 });
  const cut = apply(s, { op: 'split_clip', clip_id: 'a', at: 40, new_id: 'b' });
  assert.equal(ids(cut), 'ab');
  // The other take ends before the cut, so neither half has it.
  assert.deepEqual(cut.primary.map((c) => c.takes), [[{ media_id: 'm1', source_in: 10, source_out: 40 }], [{ media_id: 'm1', source_in: 40, source_out: 100 }]]);
  assert.throws(() => apply(s, { op: 'split_clip', clip_id: 'a', at: 10, new_id: 'b' }), EditError);
});

test('a clip edit changes that clip alone, holds through a split and can be taken back', () => {
  const s = apply(three(), { op: 'edit_clip', clip_id: 'b', patch: { speed: 2, mute: true } });
  assert.deepEqual([s.primary[1]!.speed, s.primary[1]!.mute, s.primary[0]!.speed], [2, true, undefined]);
  const halves = apply(s, { op: 'split_clip', clip_id: 'b', at: 40, new_id: 'b2' });
  assert.deepEqual(halves.primary.slice(1, 3).map((c) => c.speed), [2, 2]);
  assert.equal(apply(s, { op: 'edit_clip', clip_id: 'b', patch: { speed: undefined } }).primary[1]!.speed, undefined);
  assert.throws(() => apply(s, { op: 'edit_clip', clip_id: 'b', patch: { speed: 9 } }), EditError);
});
