import { create } from 'zustand';

import type { LibraryItem } from '@/lib/library';
import { readDoc, writeDoc } from '@/local/store';

/** People, places and objects kept for every film, newest first. Changing them goes through src/local/library.ts. */
type LibraryState = {
  items: LibraryItem[];
  /** Entries being drawn right now, and why the last drawing of one failed. Not saved. */
  drawing: Record<string, true>;
  failed: Record<string, string>;
};

const DOC = 'library';

export const useLibrary = create<LibraryState>(() => ({ items: [], drawing: {}, failed: {} }));

let timer: ReturnType<typeof setTimeout> | null = null;
useLibrary.subscribe((state, before) => {
  if (state.items === before.items) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void writeDoc(DOC, state.items), 300);
});

export const findItem = (id: string | null | undefined) => useLibrary.getState().items.find((x) => x.id === id);

export function putItem(item: LibraryItem) {
  useLibrary.setState((s) => ({ items: s.items.some((x) => x.id === item.id) ? s.items.map((x) => (x.id === item.id ? item : x)) : [item, ...s.items] }));
}

export function dropItem(id: string) {
  useLibrary.setState((s) => ({ items: s.items.filter((x) => x.id !== id) }));
}

export function markDrawing(id: string, on: boolean, error?: string) {
  useLibrary.setState((s) => {
    const { [id]: _d, ...drawing } = s.drawing;
    const { [id]: _f, ...failed } = s.failed;
    return { drawing: on ? { ...drawing, [id]: true } : drawing, failed: error ? { ...failed, [id]: error } : failed };
  });
}

/** `photos` are the people kept by app 1.4 and earlier, which join the library the first time it opens. */
export async function loadLibrary(photos: () => Promise<{ id: string; created: number }[]>) {
  const saved =
    (await readDoc<LibraryItem[]>(DOC)) ??
    (await photos()).map((p): LibraryItem => ({ id: p.id, kind: 'person', name: '', look: '', picture: p.id, drawn: false, created: p.created }));
  useLibrary.setState((now) => ({ items: [...now.items, ...saved.filter((x) => (x.picture || x.name.trim() || x.look.trim()) && !now.items.some((y) => y.id === x.id))] }));
}
