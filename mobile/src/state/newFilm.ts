import { create } from 'zustand';

/** The picks of a film being set up, kept across the new-film screens. */
type NewFilm = {
  genre: string | null;
  format: string | null;
  director: string | null;
  logline: string;
  minutes: number;
  language: string;
  set: (patch: Partial<Omit<NewFilm, 'set' | 'reset'>>) => void;
  reset: () => void;
};

const empty = { genre: null, format: null, director: null, logline: '', minutes: 2, language: 'English' };

export const useNewFilm = create<NewFilm>((set) => ({
  ...empty,
  set: (patch) => set(patch),
  reset: () => set(empty),
}));
