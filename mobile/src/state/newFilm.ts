import { create } from 'zustand';

import { readDoc, removeDoc, writeDoc } from '@/local/store';

/** The picks of a film being set up, kept so it survives going back. */
type NewFilm = {
  director: string;
  /** Null takes the kind of story the director's style suits best. */
  genre: string | null;
  format: string;
  /** Library entries the story is written around. */
  cast: string[];
  logline: string;
  minutes: number;
  language: string;
  set: (patch: Partial<Omit<NewFilm, 'set' | 'reset'>>) => void;
  reset: () => void;
};

type Picks = Omit<NewFilm, 'set' | 'reset'>;

const empty: Picks = { genre: null, format: 'short', director: 'quiet-realism', cast: [], logline: '', minutes: 2, language: 'English' };

export const useNewFilm = create<NewFilm>((set) => ({
  ...empty,
  set: (patch) => set(patch),
  reset: () => set(empty),
}));

const DOC = 'new-film';
let timer: ReturnType<typeof setTimeout> | null = null;

// Kept on the phone as well, so a half-made film survives the app being closed.
useNewFilm.subscribe(({ set: _s, reset: _r, ...picks }) => {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void (picks.logline ? writeDoc(DOC, picks) : removeDoc(DOC)), 400);
});

/** Puts back a half-made film from the last time the app ran. */
export async function loadNewFilm() {
  const saved = await readDoc<Partial<Picks>>(DOC);
  const now = useNewFilm.getState();
  if (saved && !now.logline) {
    // Films half made in app 1.5 could have no format or director yet.
    const picked = Object.fromEntries(Object.entries(saved).filter(([, v]) => v !== null));
    useNewFilm.setState({ ...empty, ...picked });
  }
}
