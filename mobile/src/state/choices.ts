import { create } from 'zustand';

import { readDoc, writeDoc } from '@/local/store';

/**
 * What the person picked for making video, so going back, closing the sheet
 * or closing the app never undoes it. The model and its resolution are kept
 * for the whole film and for each tool; length, sound and what a shot
 * starts on are kept for that shot. Keys name where the choice was made.
 */
export type Choice = {
  model?: string;
  resolution?: string;
  seconds?: number;
  audio?: boolean;
  begin?: 'edge' | 'still' | 'new';
  /** Library entries whose pictures go with the shot. */
  cast?: string[];
};
type Choices = { picks: Record<string, Choice> };

const DOC = 'choices';
const NONE: Choice = {};

export const useChoices = create<Choices>(() => ({ picks: {} }));

let timer: ReturnType<typeof setTimeout> | null = null;
function save() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void writeDoc(DOC, useChoices.getState().picks), 300);
}

export const choiceOf = (state: Choices, key: string) => state.picks[key] ?? NONE;

export function choose(key: string, patch: Choice) {
  useChoices.setState((s) => ({ picks: { ...s.picks, [key]: { ...choiceOf(s, key), ...patch } } }));
  save();
}

export function forgetChoice(key: string) {
  useChoices.setState((s) => {
    const { [key]: _gone, ...picks } = s.picks;
    return { picks };
  });
  save();
}

/** The model and resolution for every new shot of a film. */
export const filmChoice = (film: string) => `film:${film}`;
/** The length and sound of one planned shot, wherever it is made from. */
export const shotChoice = (shot: string) => `shot:${shot}`;

/** Reads the saved choices once at start; anything picked meanwhile wins. */
export async function loadChoices() {
  const saved = await readDoc<Choices['picks']>(DOC);
  if (saved) useChoices.setState((now) => ({ picks: { ...saved, ...now.picks } }));
}
