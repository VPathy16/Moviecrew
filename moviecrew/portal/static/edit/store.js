// The document: the film's latest sequence as the server last returned it.
//
// `{revision, sequence, media}` is only ever replaced by a server answer;
// nothing here applies an edit locally. Changes go through one queue so
// exactly one request is in flight: each is sent against the revision the
// previous answer returned, so two quick edits never race each other.
//
// Outcomes, each reported through a 'status' event and the promise that
// `dispatch` returns (an edit is never dropped without saying so):
// * 200: adopt the answer; push the revision the edit was based on onto
//   the undo stack and clear redo.
// * network failure or 5xx: retry the *same* request_id a few times; the
//   server replays the first answer if the request had in fact landed.
// * 409: another tab saved first. Adopt the server's latest, clear the
//   undo/redo stacks (their revisions describe a history this tab no
//   longer owns), report that the change was not applied, and refuse the
//   edits still queued behind it: they were made against the old film.
// * 400 (and other 4xx): report the server's message; the film is unchanged.
//
// Undo and redo are stacks of revision numbers replayed through
// `/sequence/restore`, which appends a new revision equal to an old one.

const RETRY_DELAYS_MS = [250, 750, 1500, 3000, 5000];

function defaultId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A readable message from a FastAPI error body. */
export function errorMessage(body, status) {
  const detail = body && body.detail;
  if (typeof detail === 'string' && detail) return detail;
  if (Array.isArray(detail) && detail.length) {
    return detail.map((d) => (d && d.msg) || String(d)).join('; ');
  }
  if (body && typeof body.error === 'string') return body.error;
  return `The server answered ${status}.`;
}

export function createStore({ project, fetch, makeId = defaultId, sleep = defaultSleep, retryDelays = RETRY_DELAYS_MS }) {
  if (typeof fetch !== 'function') throw new Error('createStore needs a fetch function');
  const base = `/api/projects/${encodeURIComponent(project)}/sequence`;
  let state = { revision: null, sequence: null, media: {} };
  const undoStack = [];
  const redoStack = [];
  const listeners = new Map();
  let chain = Promise.resolve();
  let pending = 0;
  // Bumped by a conflict: queued work captured an older epoch and is refused.
  let epoch = 0;

  function on(type, fn) {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(fn);
    return () => listeners.get(type).delete(fn);
  }

  function emit(type, detail) {
    for (const fn of [...(listeners.get(type) || [])]) {
      try {
        fn(detail);
      } catch (error) {
        // A listener's bug must not wedge the queue.
        console.error(error);
      }
    }
  }

  function adopt(answer, cause) {
    state = {
      revision: answer.revision,
      sequence: answer.sequence,
      media: answer.media ? answer.media : { ...state.media },
    };
    emit('change', { ...state, cause });
  }

  function status(kind, extra = {}) {
    emit('status', { kind, pending, revision: state.revision, ...extra });
  }

  async function request(method, url, body) {
    // Returns {status, body}; a rejected fetch or an unreadable body becomes status 0.
    try {
      const response = await fetch(url, {
        method,
        headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      let data = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }
      return { status: response.status, body: data };
    } catch (error) {
      return { status: 0, body: null, error };
    }
  }

  // POST with retries: a lost response is retried with the identical body
  // (same request_id), which the server answers from its first result.
  async function post(url, body) {
    let result = await request('POST', url, body);
    for (let attempt = 0; attempt < retryDelays.length && (result.status === 0 || result.status >= 500); attempt++) {
      status('retrying', { attempt: attempt + 1 });
      await sleep(retryDelays[attempt]);
      result = await request('POST', url, body);
    }
    return result;
  }

  // Every task resolves to {outcome, kind, extra}: the wrapper takes the
  // task off the pending count first, so the final status a listener sees
  // already says how much work is still queued.
  function enqueue(task) {
    pending += 1;
    status('saving');
    const run = chain.then(task).then(({ outcome, kind, extra }) => {
      pending -= 1;
      status(kind, extra);
      return outcome;
    });
    chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  // Shared answer handling for commands and restore. `onApplied(previous)`
  // records history; it runs only when the change was applied.
  async function settle(result, onApplied) {
    const previous = state.revision;
    if (result.status === 200 && result.body && typeof result.body.revision === 'number') {
      adopt(result.body, 'edit');
      onApplied(previous);
      return { outcome: { ok: true, revision: state.revision }, kind: 'saved' };
    }
    if (result.status === 409 && result.body && typeof result.body.revision === 'number' && result.body.sequence) {
      epoch += 1;
      undoStack.length = 0;
      redoStack.length = 0;
      adopt({ revision: result.body.revision, sequence: result.body.sequence }, 'conflict');
      // The 409 body has no media map; fetch it so new clips can be shown.
      const fresh = await request('GET', base);
      if (fresh.status === 200 && fresh.body && fresh.body.revision >= state.revision) adopt(fresh.body, 'conflict');
      const message = 'Changed in another tab — reloaded to latest. Your last change was not applied.';
      return { outcome: { ok: false, reason: 'conflict', message }, kind: 'conflict', extra: { message } };
    }
    if (result.status === 0 || result.status >= 500) {
      const message = 'Could not reach the server, so the last change may not have been saved. Your next edit will check.';
      return { outcome: { ok: false, reason: 'network', message }, kind: 'error', extra: { message } };
    }
    const message = errorMessage(result.body, result.status);
    return { outcome: { ok: false, reason: 'refused', message }, kind: 'refused', extra: { message } };
  }

  function staleRefusal() {
    const message = 'Not applied: the film changed in another tab before this change was sent.';
    return { outcome: { ok: false, reason: 'conflict', message }, kind: 'conflict', extra: { message } };
  }

  /** Fetch the latest sequence. Queued, so it never overtakes an edit. */
  function load() {
    return enqueue(async () => {
      const result = await request('GET', base);
      if (result.status !== 200 || !result.body) {
        const message = result.status === 0 ? 'Could not reach the server.' : errorMessage(result.body, result.status);
        const reason = result.status === 0 ? 'network' : 'refused';
        return { outcome: { ok: false, reason, status: result.status, message }, kind: 'error', extra: { message } };
      }
      adopt(result.body, 'load');
      return { outcome: { ok: true, revision: state.revision }, kind: 'loaded' };
    });
  }

  /**
   * Send `commands` (an array of command dicts) as one revision. Resolves to
   * {ok: true, revision} or {ok: false, reason, message}; never rejects.
   */
  function dispatch(commands, label) {
    const captured = epoch;
    return enqueue(async () => {
      if (captured !== epoch) return staleRefusal();
      const body = { base_revision: state.revision ?? 0, commands, request_id: makeId() };
      if (label) body.label = String(label).slice(0, 200);
      const result = await post(`${base}/commands`, body);
      return settle(result, (previous) => {
        undoStack.push(previous);
        redoStack.length = 0;
      });
    });
  }

  function restoreFrom(fromStack, toStack, what) {
    const captured = epoch;
    return enqueue(async () => {
      if (captured !== epoch) return staleRefusal();
      if (!fromStack.length) {
        const message = `Nothing to ${what}.`;
        return { outcome: { ok: false, reason: 'empty', message }, kind: 'idle', extra: { message } };
      }
      const target = fromStack.pop();
      const body = { base_revision: state.revision ?? 0, revision: target, request_id: makeId() };
      const result = await post(`${base}/restore`, body);
      const settled = await settle(result, (previous) => toStack.push(previous));
      if (!settled.outcome.ok && settled.outcome.reason === 'network') fromStack.push(target);
      return settled;
    });
  }

  return {
    on,
    load,
    dispatch,
    undo: () => restoreFrom(undoStack, redoStack, 'undo'),
    redo: () => restoreFrom(redoStack, undoStack, 'redo'),
    /** Resolves once every queued request has been answered. */
    idle: () => chain,
    get state() {
      return state;
    },
    get revision() {
      return state.revision;
    },
    get sequence() {
      return state.sequence;
    },
    get media() {
      return state.media;
    },
    get pending() {
      return pending;
    },
    get canUndo() {
      return undoStack.length > 0;
    },
    get canRedo() {
      return redoStack.length > 0;
    },
    /** Copies of the stacks, for tests and the status line. */
    get history() {
      return { undo: [...undoStack], redo: [...redoStack] };
    },
  };
}
