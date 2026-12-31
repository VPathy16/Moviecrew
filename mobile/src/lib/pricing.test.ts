/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';

import { costLevel, filmCost, perSecond, rangeLabel, usd } from './pricing.ts';

test('usd formats small, whole and large amounts', () => {
  assert.equal(usd(0.1), '$0.10');
  assert.equal(usd(12), '$12');
  assert.equal(usd(12.5), '$12.50');
  assert.equal(usd(1234.4), '$1,234');
  assert.equal(perSecond(0.28), '$0.28/s');
});

test('film cost spans one take to the planning multiplier', () => {
  assert.deepEqual(filmCost(0.1, 2), { low: 12, high: 24 });
  assert.equal(rangeLabel(filmCost(0.4, 5)), '$120 – $240');
  assert.deepEqual(filmCost(0.1, -1), { low: 0, high: 0 });
});

test('cost level ranks tiers cheapest to dearest', () => {
  const rates = [0.1, 0.28, 0.4];
  assert.equal(costLevel(0.1, rates), 1);
  assert.equal(costLevel(0.28, rates), 2);
  assert.equal(costLevel(0.4, rates), 3);
});
