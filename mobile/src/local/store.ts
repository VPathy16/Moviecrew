import { Directory, File, Paths } from 'expo-file-system';

/**
 * The app's own data on the phone: small JSON documents (films, their
 * timelines, generation jobs) kept as files in the app's documents folder.
 * Each write goes to a temporary file that then replaces the old one, so a
 * crash mid-write never leaves half a document. Writes to one key run in
 * order. The browser build uses store.web.ts.
 */

const root = new Directory(Paths.document, 'moviecrew');
const queues = new Map<string, Promise<unknown>>();

const fileFor = (key: string) => new File(root, `${key.replace(/[^a-zA-Z0-9_.-]/g, '_')}.json`);

function ensureRoot() {
  if (!root.exists) root.create({ intermediates: true, idempotent: true });
}

export async function readDoc<T>(key: string): Promise<T | null> {
  await queues.get(key);
  const file = fileFor(key);
  if (!file.exists) return null;
  try {
    return JSON.parse(await file.text()) as T;
  } catch {
    return null;
  }
}

export function writeDoc(key: string, value: unknown): Promise<void> {
  const run = (queues.get(key) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    ensureRoot();
    const temp = new File(root, `.${key.replace(/[^a-zA-Z0-9_.-]/g, '_')}.tmp`);
    if (temp.exists) temp.delete();
    temp.create();
    await temp.write(JSON.stringify(value));
    temp.move(fileFor(key), { overwrite: true });
  });
  queues.set(key, run);
  return run;
}

export async function removeDoc(key: string) {
  await queues.get(key);
  const file = fileFor(key);
  if (file.exists) file.delete();
}
