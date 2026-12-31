/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';

import { together } from './together.ts';

test('works through every item, in order, a few at a time', async () => {
  const started: number[] = [];
  let now = 0;
  let most = 0;
  await together([1, 2, 3, 4, 5, 6, 7], async (n) => {
    started.push(n);
    most = Math.max(most, ++now);
    await new Promise((done) => setTimeout(done, 2));
    now--;
  });
  assert.deepEqual(started, [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(most, 3);
  await together([], () => assert.fail());
});
