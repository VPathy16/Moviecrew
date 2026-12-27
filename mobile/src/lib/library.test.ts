/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { castFrom, castItems, drawPrompt, givenFrom, named, partId, photoOf, withReferences, type LibraryItem, needsSheet } from './library.ts';

const item = (id: string, name: string, extra: Partial<LibraryItem> = {}): LibraryItem => ({
  id, name, kind: 'person', look: '', picture: `${id}-pic`, drawn: false, created: 0, ...extra,
});

test('parts get short ids of their own, also for names in other scripts', () => {
  assert.equal(partId('Tea Stall!', 'place', new Set()), 'tea_stall');
  assert.equal(partId('José', 'person', new Set()), 'jose');
  assert.equal(partId('மீரா', 'person', new Set()), 'person');
  assert.deepEqual(castFrom([item('a', 'Meera'), item('b', 'meera'), item('c', 'மீரா'), item('d', '')]), { meera: 'a', meera_2: 'b', person: 'c', person_2: 'd' });
});

test('an entry removed from the library leaves its part uncast', () => {
  const cast = { meera: 'a', stall: 'gone' };
  assert.deepEqual(castItems(cast, [item('a', 'Meera')]).map((x) => x.ref), ['meera']);
  assert.deepEqual(castItems(undefined, []), []);
  assert.deepEqual(givenFrom({ x: 'a' }, [item('a', ' ', { look: ' tall ' })]), [{ ref: 'x', kind: 'person', name: '', look: 'tall' }]);
});

test('names are found as whole words in any script', () => {
  const people = [item('a', 'Ana'), item('b', 'மீரா'), item('c', '')];
  assert.deepEqual(named('A banana on the table', people), []);
  assert.deepEqual(named('A banana for ana.', people).map((p) => p.id), ['a']);
  assert.deepEqual(named('மீரா walks in', people).map((p) => p.id), ['b']);
});

test('the prompt numbers the pictures in the order they are sent', () => {
  assert.equal(withReferences('She walks.', []), 'She walks.');
  const text = withReferences('She walks.', [{ name: 'Meera', kind: 'person' }, { name: 'Tea stall', kind: 'place' }]);
  assert.match(text, /^She walks\.\nReference images: image 1 is Meera; image 2 is the place, Tea stall\.\nKeep each person’s face/);
  assert.ok(!withReferences('x', [{ name: 'Lamp', kind: 'object' }]).includes('person'));
});

test('a drawing keeps to its photo only when there is one', () => {
  const meera = { kind: 'person' as const, name: 'Meera', look: 'Green sari' };
  assert.match(drawPrompt(meera, { from: true }), /character sheet[\s\S]*front, from the side and from the back[\s\S]*Keep the identity/);
  const shot = item('a', 'Ana');
  assert.equal(photoOf(shot), 'a-pic');
  assert.equal(photoOf({ ...shot, drawn: true }), null);
  assert.equal(photoOf({ ...shot, drawn: true, photo: 'own' }), 'own');
  const fresh = drawPrompt(meera, { from: false, style: 'Soft grain' });
  assert.ok(!fresh.includes('reference image exactly'));
  assert.match(fresh, /Subject: Meera: Green sari\.\nColour and texture suit this film: Soft grain\./);
});

test('a person known only from a photo is offered a character sheet', () => {
  const photo = { id: 'p', kind: 'person' as const, name: '', look: '', picture: 'a', drawn: false, photo: 'a', created: 1 };
  assert.equal(needsSheet(photo), true);
  assert.equal(needsSheet({ ...photo, picture: 'b', drawn: true }), false);
  assert.equal(needsSheet({ ...photo, picture: null, photo: null }), false);
  assert.equal(needsSheet({ ...photo, kind: 'place' }), false);
});
