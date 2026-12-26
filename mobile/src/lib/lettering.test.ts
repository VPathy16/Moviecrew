/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';

import { lineWidth, posterLines, scriptOf } from './lettering.ts';

const box = { width: 360, height: 300, largest: 140 };

test('each script gets a typeface that can draw it', () => {
  assert.equal(scriptOf('The Tea Stall – 2’s “end”'), 'latin');
  assert.equal(scriptOf('மழை Rain'), 'tamil');
  assert.equal(scriptOf('बारिश'), 'other');
});

test('a poster title fills its box without leaving it', () => {
  for (const title of ['The Tea Stall', 'Rain', 'A Very Long Night at the Edge of the World', 'மழைக்கால தேநீர்', 'Mmmmmmmmmmmmmmmmmmmm']) {
    const { lines, size } = posterLines(title, box);
    assert.ok(size > 20 && size <= box.largest, `${title}: ${size}`);
    assert.ok(lines.length <= 3);
    assert.equal(lines.join(' ').split(' ').length, Math.min(9, title.split(' ').length));
    for (const line of lines) assert.ok(lineWidth(line) * size <= box.width + 1, line);
    assert.ok(lines.length * size <= box.height);
  }
  // Widths measured in Catamaran Black: never estimated narrower than they are.
  for (const [word, width] of [['மழையில்', 5.8], ['சென்னை', 5.75], ['மௌனம்', 5.47], ['பொன்னியின் செல்வன்', 13.88], ['வானம்', 4.24]] as const) assert.ok(lineWidth(word) >= width, word);
  assert.deepEqual(posterLines('The Tea Stall', { ...box, most: 2 }).lines, ['The Tea', 'Stall']);
  assert.deepEqual(posterLines('  ', box), { lines: [], size: 0 });
});
