/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';

import { COLOUR, FRAMING } from './edits.ts';
import { exportName, exportPlan, exportSize, fileSize } from './exportPlan.ts';
import { applyAll, emptySequence, newClip } from './sequence.ts';

test('the resolution is the shorter side and both sides are even', () => {
  assert.deepEqual(exportSize('16:9', '1080p'), { width: 1920, height: 1080 });
  assert.deepEqual(exportSize('9:16', '720p'), { width: 720, height: 1280 });
  assert.deepEqual(exportSize('16:9', '480p'), { width: 854, height: 480 });
  assert.deepEqual(exportSize('21:9', '1080p'), { width: 2520, height: 1080 });
});

test('clips keep timeline order; a trimmed end is in seconds and an untrimmed one is open', () => {
  const s = applyAll(emptySequence('9:16'), [
    { op: 'insert_clip', clip: newClip('b', 'mb', 1, 120), index: 0 },
    { op: 'insert_clip', clip: newClip('a', 'ma', 24, 72), index: 0 },
  ]);
  const plan = exportPlan(s, { ma: { frames: 120 }, mb: { frames: 120 } }, { resolution: '720p', quality: 'standard' });
  const plain = { mute: false, volume: 1, speed: 1, cover: true, turns: 0, angle: 0, scale: 1, x: 0, y: 0, flip: false, colour: null };
  assert.deepEqual(plan.clips, [
    { mediaId: 'ma', start: 1, end: 3, ...plain },
    { mediaId: 'mb', start: 1 / 24, end: null, ...plain },
  ]);
  assert.equal(plan.seconds, (48 + 119) / 24);
});

test('edits to a clip reach the saved film', () => {
  const s = applyAll(emptySequence(), [
    { op: 'insert_clip', clip: newClip('a', 'ma', 0, 96), index: 0 },
    { op: 'edit_clip', clip_id: 'a', patch: { speed: 2, mute: true, framing: { ...FRAMING, fit: 'contain', turns: 1, x: 0.2 }, colour: { ...COLOUR, saturation: 0 } } },
  ]);
  const plan = exportPlan(s, {}, { resolution: '720p', quality: 'high' });
  const [clip] = plan.clips;
  assert.equal(plan.seconds, 2);
  assert.deepEqual([clip!.end, clip!.speed, clip!.mute, clip!.cover, clip!.turns, clip!.x], [4, 2, true, false, 1, 0.2]);
  assert.equal(clip!.colour?.length, 12);
});

test('better quality asks for more bits', () => {
  const s = applyAll(emptySequence(), [{ op: 'insert_clip', clip: newClip('a', 'ma', 0, 240), index: 0 }]);
  const at = (quality: 'standard' | 'high' | 'best') => exportPlan(s, {}, { resolution: '1080p', quality });
  assert.ok(at('standard').videoBitrate < at('high').videoBitrate && at('high').videoBitrate < at('best').videoBitrate);
  assert.ok(at('best').bytes > at('standard').bytes);
});

test('names and sizes read well', () => {
  const stamp = new Date(2026, 11, 23, 9, 5, 7).getTime();
  assert.equal(exportName('The Tea/Stall: Rain!', stamp), 'The-Tea-Stall-Rain-20261223-090507');
  assert.equal(exportName('மழை', stamp), 'மழை-20261223-090507');
  assert.equal(exportName('…', stamp), 'MovieCrew-20261223-090507');
  assert.equal(fileSize(8_400_000), '8.4 MB');
  assert.equal(fileSize(1_240_000_000), '1.2 GB');
});
