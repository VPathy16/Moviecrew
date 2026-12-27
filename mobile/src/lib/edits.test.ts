/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { COLOUR, colourFilters, colourMatrix, fittedSize, FRAMING, mirrored, refitted, settle, turned, volumeOf, volumePatch } from './edits.ts';

const near = (a: number, b: number, slack = 0.002) => assert.ok(Math.abs(a - b) < slack, `${a} is not ${b}`);
const paint = (m: readonly number[], [r, g, b]: [number, number, number]) => [0, 4, 8].map((i) => m[i]! * r + m[i + 1]! * g + m[i + 2]! * b + m[i + 3]!);

test('a picture fills the frame or shows whole, and is fitted again when it lies on its side', () => {
  const phone = { width: 1080, height: 1920 };
  const wide = { width: 320, height: 180 };
  assert.deepEqual(fittedSize(wide, wide, FRAMING, 'cover'), wide);
  assert.equal(Math.round(fittedSize(phone, wide, FRAMING, 'cover').width), 320);
  assert.equal(Math.round(fittedSize(phone, wide, FRAMING, 'contain').height), 180);
  assert.equal(Math.round(fittedSize(phone, wide, { fit: 'contain', turns: 0 }, 'cover').height), 180, 'the clip has the last word');
  const side = fittedSize(phone, wide, { fit: null, turns: 1 }, 'contain');
  assert.deepEqual([Math.round(side.width), Math.round(side.height)], [180, 320], 'turned, it fits exactly');
});

test('fingers settle on straight, centred and original size', () => {
  const loose = settle({ ...FRAMING, angle: 88, scale: 1.01, x: 0.01, y: -0.3 });
  assert.deepEqual([loose.angle, loose.scale, loose.x, loose.y], [90, 1, 0, -0.3]);
  assert.equal(settle({ ...FRAMING, angle: 350 }).angle, -10);
  assert.equal(settle({ ...FRAMING, scale: 90 }).scale, 6);
  assert.equal(settle({ ...FRAMING, angle: 20 }).angle, 20);
});

test('turning goes round and mirroring is as seen', () => {
  let f = FRAMING;
  for (let i = 0; i < 4; i++) f = turned(f);
  assert.deepEqual(f, FRAMING);
  const leaning = mirrored({ ...FRAMING, turns: 1, angle: 10 });
  assert.deepEqual([leaning.flip, leaning.turns, leaning.angle], [true, 3, -10]);
  assert.deepEqual(mirrored(mirrored({ ...FRAMING, turns: 1, angle: 10 })), { ...FRAMING, turns: 1, angle: 10 });
  assert.deepEqual(refitted({ ...leaning, scale: 3 }, 'contain'), { ...FRAMING, fit: 'contain', turns: 3, flip: true });
});

test('loudness survives the round trip and silence is a mute', () => {
  for (const v of [0.1, 0.5, 1, 2]) near(volumeOf({ gain_db: 0, ...volumePatch(v) }), v);
  assert.deepEqual(volumePatch(0), { mute: true });
  assert.equal(volumePatch(1).gain_db, 0);
  assert.equal(volumeOf({ mute: true, gain_db: 3 }), 0);
});

test('the saved film gets the colours the preview filters give', () => {
  assert.equal(colourMatrix(COLOUR), null);
  assert.equal(colourFilters(COLOUR), undefined);
  const grey = paint(colourMatrix({ ...COLOUR, saturation: 0 })!, [1, 0, 0]);
  grey.forEach((c) => near(c, 0.213));
  const flat = paint(colourMatrix({ ...COLOUR, contrast: 0 })!, [0.9, 0.1, 0.4]);
  flat.forEach((c) => near(c, 0.5));
  // Brightness first, then contrast: 0.4 doubles to 0.8, then 1.5 times further from the middle.
  near(paint(colourMatrix({ ...COLOUR, brightness: 2, contrast: 1.5 })!, [0.4, 0.4, 0.4])[0]!, 0.95);
  const sepia = paint(colourMatrix({ ...COLOUR, warmth: 1 })!, [1, 1, 1]);
  near(sepia[0]!, 1.351);
  near(sepia[2]!, 0.937);
});
