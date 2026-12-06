import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createStore, errorMessage } from '../../moviecrew/portal/static/edit/store.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));

function sequence(n) {
  return { version: 2, rate: { num: 24, den: 1 }, canvas: { aspect_ratio: '16:9', fit: 'contain', resolution: '720p' }, primary: [], lanes: [], n };
}

// A scripted fetch. Each request waits for the test to answer it, so the
// test controls ordering. `answer` takes a status and body, or an Error
// to make fetch reject (a network failure).
function fakeServer() {
  const requests = [];
  const waiting = [];
  const fetch = (url, options = {}) => {
    const request = { url, method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : undefined };
    requests.push(request);
    return new Promise((resolve, reject) => {
      waiting.push({ request, resolve, reject });
    });
  };
  async function answer(status, body) {
    await flush();
    const next = waiting.shift();
    assert.ok(next, 'no request is waiting for an answer');
    if (status instanceof Error) next.reject(status);
    else next.resolve({ status, json: async () => body });
    await flush();
    return next.request;
  }
  return { fetch, requests, answer, get waiting() { return waiting.length; } };
}

function makeStore(server, extra = {}) {
  let n = 0;
  const statuses = [];
  const store = createStore({ project: 'film-a', fetch: server.fetch, makeId: () => `req-${++n}`, sleep: async () => {}, ...extra });
  store.on('status', (s) => statuses.push(s));
  return { store, statuses };
}

const ok = (revision) => ({ revision, sequence: sequence(revision), media: { m1: { kind: 'video', frames: 48 } } });

async function loaded(server, store, revision = 1) {
  const done = store.load();
  const request = await server.answer(200, ok(revision));
  assert.equal(request.url, '/api/projects/film-a/sequence');
  await done;
}

test('load adopts the server state and emits change', async () => {
  const server = fakeServer();
  const { store } = makeStore(server);
  const changes = [];
  store.on('change', (c) => changes.push(c));
  await loaded(server, store, 7);
  assert.equal(store.revision, 7);
  assert.equal(store.sequence.n, 7);
  assert.deepEqual(store.media.m1, { kind: 'video', frames: 48 });
  assert.equal(changes.length, 1);
  assert.equal(changes[0].cause, 'load');
});

test('project ids are escaped into the URL', async () => {
  const server = fakeServer();
  const store = createStore({ project: 'a b/c', fetch: server.fetch, sleep: async () => {} });
  const done = store.load();
  const request = await server.answer(200, ok(1));
  await done;
  assert.equal(request.url, '/api/projects/a%20b%2Fc/sequence');
});

test('requests are serialised and each is based on the previous answer', async () => {
  const server = fakeServer();
  const { store } = makeStore(server);
  await loaded(server, store, 1);
  const first = store.dispatch([{ op: 'remove_clip', clip_id: 'a' }], 'Delete');
  const second = store.dispatch([{ op: 'remove_clip', clip_id: 'b' }]);
  await flush();
  assert.equal(server.waiting, 1, 'only one request in flight');
  assert.equal(store.pending, 2);
  const sent1 = await server.answer(200, ok(2));
  assert.equal(sent1.url, '/api/projects/film-a/sequence/commands');
  assert.deepEqual(sent1.body, { base_revision: 1, commands: [{ op: 'remove_clip', clip_id: 'a' }], request_id: 'req-1', label: 'Delete' });
  const sent2 = await server.answer(200, ok(3));
  assert.equal(sent2.body.base_revision, 2, 'sent against the revision the first answer returned');
  assert.equal(sent2.body.request_id, 'req-2');
  assert.deepEqual(await first, { ok: true, revision: 2 });
  assert.deepEqual(await second, { ok: true, revision: 3 });
  assert.equal(store.pending, 0);
  assert.equal(store.revision, 3);
});

test('a network failure retries with the same request id', async () => {
  const server = fakeServer();
  const { store, statuses } = makeStore(server);
  await loaded(server, store, 4);
  const done = store.dispatch([{ op: 'remove_clip', clip_id: 'a' }]);
  const attempt1 = await server.answer(new TypeError('Failed to fetch'));
  const attempt2 = await server.answer(502, { detail: 'Bad gateway' });
  const attempt3 = await server.answer(200, ok(5));
  assert.equal(attempt1.body.request_id, 'req-1');
  assert.deepEqual(attempt2.body, attempt1.body);
  assert.deepEqual(attempt3.body, attempt1.body);
  assert.deepEqual(await done, { ok: true, revision: 5 });
  assert.ok(statuses.some((s) => s.kind === 'retrying'));
  assert.equal(statuses.at(-1).kind, 'saved');
});

test('giving up after retries reports the failure, keeps the film, and does not record history', async () => {
  const server = fakeServer();
  const { store, statuses } = makeStore(server, { retryDelays: [1, 1] });
  await loaded(server, store, 4);
  const done = store.dispatch([{ op: 'remove_clip', clip_id: 'a' }]);
  for (let i = 0; i < 3; i++) await server.answer(new TypeError('offline'));
  const outcome = await done;
  assert.equal(outcome.ok, false);
  assert.equal(outcome.reason, 'network');
  assert.equal(statuses.at(-1).kind, 'error');
  assert.match(statuses.at(-1).message, /may not have been saved/);
  assert.equal(store.revision, 4);
  assert.equal(store.canUndo, false);
});

test('a 409 adopts the latest, reports it, clears history and refuses edits queued behind it', async () => {
  const server = fakeServer();
  const { store, statuses } = makeStore(server);
  await loaded(server, store, 1);
  const applied = store.dispatch([{ op: 'remove_clip', clip_id: 'x' }]);
  await server.answer(200, ok(2));
  await applied;
  assert.equal(store.canUndo, true);
  const conflicted = store.dispatch([{ op: 'remove_clip', clip_id: 'a' }]);
  const queued = store.dispatch([{ op: 'remove_clip', clip_id: 'b' }]);
  await server.answer(409, { detail: 'changed elsewhere', revision: 9, sequence: sequence(9) });
  // the store fetches the media map the 409 body lacks
  const refresh = await server.answer(200, ok(9));
  assert.equal(refresh.method, 'GET');
  const outcome = await conflicted;
  assert.equal(outcome.ok, false);
  assert.equal(outcome.reason, 'conflict');
  assert.equal(store.revision, 9);
  assert.equal(store.sequence.n, 9);
  assert.equal(store.canUndo, false);
  assert.equal(store.canRedo, false);
  const second = await queued;
  assert.equal(second.reason, 'conflict');
  assert.equal(server.requests.filter((r) => r.method === 'POST').length, 2, 'the queued edit was never sent');
  const conflictStatus = statuses.find((s) => s.kind === 'conflict');
  assert.match(conflictStatus.message, /another tab/);
  // an edit made after the conflict goes through against the new revision
  const after = store.dispatch([{ op: 'remove_clip', clip_id: 'c' }]);
  const sent = await server.answer(200, ok(10));
  assert.equal(sent.body.base_revision, 9);
  assert.equal((await after).ok, true);
});

test('a 400 reports the server message and leaves the film alone', async () => {
  const server = fakeServer();
  const { store, statuses } = makeStore(server);
  await loaded(server, store, 3);
  const changes = [];
  store.on('change', (c) => changes.push(c));
  const done = store.dispatch([{ op: 'split_clip', clip_id: 'a', frame: 0, new_id: 'n' }]);
  await server.answer(400, { detail: 'Command 1 of 1: cannot split' });
  const outcome = await done;
  assert.deepEqual(outcome, { ok: false, reason: 'refused', message: 'Command 1 of 1: cannot split' });
  assert.equal(statuses.at(-1).kind, 'refused');
  assert.equal(statuses.at(-1).message, 'Command 1 of 1: cannot split');
  assert.equal(store.revision, 3);
  assert.equal(changes.length, 0);
  assert.equal(store.canUndo, false);
});

test('errorMessage reads FastAPI validation errors', () => {
  assert.equal(errorMessage({ detail: [{ msg: 'field required' }, { msg: 'bad' }] }, 422), 'field required; bad');
  assert.equal(errorMessage(null, 404), 'The server answered 404.');
  assert.equal(errorMessage({ error: 'nope' }, 404), 'nope');
});

test('undo and redo are revision stacks driven through restore', async () => {
  const server = fakeServer();
  const { store } = makeStore(server);
  await loaded(server, store, 1);
  let done = store.dispatch([{ op: 'remove_clip', clip_id: 'a' }]);
  await server.answer(200, ok(2));
  await done;
  done = store.dispatch([{ op: 'remove_clip', clip_id: 'b' }]);
  await server.answer(200, ok(3));
  await done;
  assert.deepEqual(store.history, { undo: [1, 2], redo: [] });

  done = store.undo();
  let sent = await server.answer(200, ok(4));
  assert.equal(sent.url, '/api/projects/film-a/sequence/restore');
  assert.deepEqual(sent.body, { base_revision: 3, revision: 2, request_id: 'req-3' });
  await done;
  assert.deepEqual(store.history, { undo: [1], redo: [3] });

  done = store.redo();
  sent = await server.answer(200, ok(5));
  assert.deepEqual(sent.body, { base_revision: 4, revision: 3, request_id: 'req-4' });
  await done;
  assert.deepEqual(store.history, { undo: [1, 4], redo: [] });

  done = store.undo();
  await server.answer(200, ok(6));
  await done;
  assert.deepEqual(store.history, { undo: [1], redo: [5] });

  // a new edit clears redo
  done = store.dispatch([{ op: 'remove_clip', clip_id: 'c' }]);
  await server.answer(200, ok(7));
  await done;
  assert.deepEqual(store.history, { undo: [1, 6], redo: [] });
  assert.equal(store.canRedo, false);
});

test('undo with nothing to undo sends nothing', async () => {
  const server = fakeServer();
  const { store } = makeStore(server);
  await loaded(server, store, 1);
  const outcome = await store.undo();
  assert.equal(outcome.reason, 'empty');
  assert.equal(server.requests.length, 1);
});

test('a refused restore (revision pruned) drops it from the stack', async () => {
  const server = fakeServer();
  const { store } = makeStore(server);
  await loaded(server, store, 1);
  let done = store.dispatch([{ op: 'remove_clip', clip_id: 'a' }]);
  await server.answer(200, ok(2));
  await done;
  done = store.undo();
  await server.answer(404, { detail: 'Revision 1 does not exist or is too old to keep' });
  const outcome = await done;
  assert.equal(outcome.reason, 'refused');
  assert.match(outcome.message, /too old/);
  assert.deepEqual(store.history, { undo: [], redo: [] });
});

test('undo is queued behind an edit in flight', async () => {
  const server = fakeServer();
  const { store } = makeStore(server);
  await loaded(server, store, 1);
  const edit = store.dispatch([{ op: 'remove_clip', clip_id: 'a' }]);
  const undo = store.undo();
  await flush();
  assert.equal(server.waiting, 1);
  await server.answer(200, ok(2));
  const sent = await server.answer(200, ok(3));
  assert.deepEqual(sent.body, { base_revision: 2, revision: 1, request_id: 'req-2' });
  assert.equal((await edit).ok, true);
  assert.equal((await undo).ok, true);
  assert.deepEqual(store.history, { undo: [], redo: [2] });
});

test('status events carry the pending count', async () => {
  const server = fakeServer();
  const { store, statuses } = makeStore(server);
  await loaded(server, store, 1);
  statuses.length = 0;
  const a = store.dispatch([{ op: 'remove_clip', clip_id: 'a' }]);
  const b = store.dispatch([{ op: 'remove_clip', clip_id: 'b' }]);
  await server.answer(200, ok(2));
  await server.answer(200, ok(3));
  await a;
  await b;
  assert.deepEqual(statuses.map((s) => [s.kind, s.pending]), [['saving', 1], ['saving', 2], ['saved', 1], ['saved', 0]]);
  assert.equal(statuses.at(-1).revision, 3);
});

test('idle resolves once the queue has drained', async () => {
  const server = fakeServer();
  const { store } = makeStore(server);
  await loaded(server, store, 1);
  let drained = false;
  store.dispatch([{ op: 'remove_clip', clip_id: 'a' }]);
  store.idle().then(() => {
    drained = true;
  });
  await flush();
  assert.equal(drained, false);
  await server.answer(200, ok(2));
  await flush();
  assert.equal(drained, true);
});
