import { create } from 'zustand';

import { readDoc, removeDoc, writeDoc } from '@/local/store';

/** The picks of a film being set up, kept across the new-film screens. */
type NewFilm = {
  genre: string | null;
  format: string | null;
  director: string | null;
  /** Library entries the story is written around. */
  cast: string[];
  logline: string;
  minutes: number;
  language: string;
  set: (patch: Partial<Omit<NewFilm, 'set' | 'reset'>>) => void;
  reset: () => void;
};

const empty = { genre: null, format: null, director: null, cast: [] as string[], logline: '', minutes: 2, language: 'English' };

export const useNewFilm = create<NewFilm>((set) => ({
  ...empty,
  set: (patch) => set(patch),
  reset: () => set(empty),
}));

type Picks = Omit<NewFilm, 'set' | 'reset'>;
const DOC = 'new-film';
let timer: ReturnType<typeof setTimeout> | null = null;

// Kept on the phone as well, so a half-made film survives the app being closed.
useNewFilm.subscribe(({ set: _s, reset: _r, ...picks }) => {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void (picks.logline || picks.genre ? writeDoc(DOC, picks) : removeDoc(DOC)), 400);
});

/** Puts back a half-made film from the last time the app ran. */
export async function loadNewFilm() {
  const saved = await readDoc<Partial<Picks>>(DOC);
  const now = useNewFilm.getState();
  if (saved && !now.genre && !now.logline) useNewFilm.setState({ ...empty, ...saved });
}
