/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { dragHandle, toFrameRange, toPixelRange } from './trim.ts';

test('handles stay inside the track and apart', () => {
  const r = { start: 0, end: 300 };
  assert.deepEqual(dragHandle(r, 'start', -20, 300, 30), { start: 0, end: 300 });
  assert.deepEqual(dragHandle(r, 'start', 290, 300, 30), { start: 270, end: 300 });
  assert.deepEqual(dragHandle(r, 'end', 400, 300, 30), { start: 0, end: 300 });
  assert.deepEqual(dragHandle({ start: 100, end: 300 }, 'end', 50, 300, 30), { start: 100, end: 130 });
});

test('past the longest length the other handle follows', () => {
  assert.deepEqual(dragHandle({ start: 0, end: 150 }, 'end', 200, 300, 30, 150), { start: 50, end: 200 });
  assert.deepEqual(dragHandle({ start: 100, end: 250 }, 'start', 40, 300, 30, 150), { start: 40, end: 190 });
});

test('pixels round to frames and back', () => {
  assert.deepEqual(toFrameRange({ start: 75, end: 225 }, 300, 120, 6), { start: 30, end: 90 });
  assert.deepEqual(toFrameRange({ start: 299, end: 300 }, 300, 120, 6), { start: 114, end: 120 });
  assert.deepEqual(toFrameRange({ start: 0, end: 0 }, 0, 120, 6), { start: 0, end: 120 });
  assert.deepEqual(toPixelRange({ start: 30, end: 90 }, 300, 120), { start: 75, end: 225 });
});
