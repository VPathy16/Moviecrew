import { Directory, File, Paths } from 'expo-file-system';

/**
 * The app's own data on the phone: small JSON documents (films, their
 * timelines, generation jobs) kept as files in the app's documents folder.
 * Each write goes to a temporary file that then replaces the old one, so a
 * crash mid-write never leaves half a document.
 * What is done to one key runs in order. The browser build uses store.web.ts.
 */

const root = new Directory(Paths.document, 'moviecrew');
const queues = new Map<string, Promise<unknown>>();

const nameOf = (key: string) => key.replace(/[^a-zA-Z0-9_.-]/g, '_');
const fileFor = (key: string) => new File(root, `${nameOf(key)}.json`);
const tempFor = (key: string) => new File(root, `.${nameOf(key)}.tmp`);

function ensureRoot() {
  if (!root.exists) root.create({ intermediates: true, idempotent: true });
}

/** Everything done to one key takes its turn. A read that overlapped a write could find the file gone and take the film for empty. */
function inTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).catch(() => undefined).then(work);
  queues.set(key, run);
  return run;
}

export function readDoc<T>(key: string): Promise<T | null> {
  return inTurn(key, async () => {
    // Android takes the old file away before the new one moves in, so a crash there leaves only the temporary one.
    const file = [fileFor(key), tempFor(key)].find((f) => f.exists);
    if (!file) return null;
    try {
      return JSON.parse(await file.text()) as T;
    } catch {
      return null;
    }
  });
}

export function writeDoc(key: string, value: unknown): Promise<void> {
  return inTurn(key, async () => {
    ensureRoot();
    const temp = tempFor(key);
    if (temp.exists) temp.delete();
    temp.create();
    await temp.write(JSON.stringify(value));
    await temp.move(fileFor(key), { overwrite: true });
  });
}

export function removeDoc(key: string): Promise<void> {
  return inTurn(key, async () => {
    for (const file of [fileFor(key), tempFor(key)]) if (file.exists) file.delete();
  });
}
