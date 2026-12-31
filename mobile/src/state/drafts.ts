import { create } from 'zustand';

import { readDoc, writeDoc } from '@/local/store';

/**
 * Words the person has typed but not used yet, such as a shot description,
 * kept by a key that names where they were typed. They survive closing the
 * sheet, going back, and the app being closed, until the words are used.
 */
type Drafts = {
  texts: Record<string, string>;
  set: (key: string, text: string) => void;
  clear: (key: string) => void;
};

const DOC = 'drafts';
let timer: ReturnType<typeof setTimeout> | null = null;

function save(texts: Record<string, string>) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void writeDoc(DOC, texts), 400);
}

export const useDrafts = create<Drafts>((set, get) => ({
  texts: {},
  set: (key, text) => {
    const texts = { ...get().texts, [key]: text };
    set({ texts });
    save(texts);
  },
  clear: (key) => {
    if (!(key in get().texts)) return;
    const { [key]: _gone, ...texts } = get().texts;
    set({ texts });
    save(texts);
  },
}));

/** Reads the saved drafts once at start; anything typed meanwhile wins. */
export async function loadDrafts() {
  const saved = await readDoc<Record<string, string>>(DOC);
  if (saved) useDrafts.setState((now) => ({ texts: { ...saved, ...now.texts } }));
}
