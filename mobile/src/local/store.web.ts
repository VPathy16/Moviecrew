/** Browser build of store.ts: the same documents in local storage. */

const prefix = 'moviecrew:';

export async function readDoc<T>(key: string): Promise<T | null> {
  const raw = globalThis.localStorage?.getItem(prefix + key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function writeDoc(key: string, value: unknown) {
  globalThis.localStorage?.setItem(prefix + key, JSON.stringify(value));
}

export async function removeDoc(key: string) {
  globalThis.localStorage?.removeItem(prefix + key);
}
