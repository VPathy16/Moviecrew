import { create } from 'zustand';

import { readDoc, writeDoc } from '@/local/store';
import type { Range } from '@/lib/trim';

/**
 * What the person has set up on the Copy a movement sheet, kept for each
 * film so closing the sheet or the app loses nothing, and so one movement
 * can be tried with several performers. Performers are shared by all films.
 */

export type Movement =
  /** A video brought in from the camera or gallery. `kept` is in frames at MOVEMENT_RATE. */
  | { kind: 'video'; media_id: string; seconds: number; ratio: string; kept: Range }
  /** A shot already in the film, whole. */
  | { kind: 'shot'; media_id: string; seconds: number };

export const MOVEMENT_RATE = { num: 24, den: 1 };

export type Performer = { id: string; created: number };
type Setup = { movement: Movement | null; performer: string | null; words: string };
type MotionState = { setups: Record<string, Setup>; performers: Performer[] };

const DOC = 'motion';
const EMPTY: Setup = { movement: null, performer: null, words: '' };

export const useMotion = create<MotionState>(() => ({ setups: {}, performers: [] }));

let timer: ReturnType<typeof setTimeout> | null = null;
useMotion.subscribe((state) => {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void writeDoc(DOC, state), 400);
});

export const setupOf = (state: MotionState, film: string) => state.setups[film] ?? EMPTY;

export function changeSetup(film: string, patch: Partial<Setup>) {
  useMotion.setState((s) => ({ setups: { ...s.setups, [film]: { ...setupOf(s, film), ...patch } } }));
}

export function addPerformer(performer: Performer) {
  useMotion.setState((s) => ({ performers: [performer, ...s.performers] }));
}

export function forgetPerformer(id: string) {
  useMotion.setState((s) => ({
    performers: s.performers.filter((p) => p.id !== id),
    setups: Object.fromEntries(Object.entries(s.setups).map(([film, x]) => [film, x.performer === id ? { ...x, performer: null } : x])),
  }));
}

export async function loadMotion() {
  const saved = await readDoc<MotionState>(DOC);
  if (saved) useMotion.setState((now) => ({ setups: { ...saved.setups, ...now.setups }, performers: [...now.performers, ...saved.performers] }));
}
