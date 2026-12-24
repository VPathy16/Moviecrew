import { router } from 'expo-router';

import { useNewFilm } from '@/state/newFilm';

/** The new-film steps in order; screens read their number from here. */
export const STEPS = ['genre', 'format', 'director', 'cast', 'story', 'review'] as const;
export const STEP_COUNT = STEPS.length;

export function stepNumber(step: (typeof STEPS)[number]) {
  return STEPS.indexOf(step) + 1;
}

/** Leave the flow and forget its picks. */
export function closeNewFilm() {
  useNewFilm.getState().reset();
  if (router.canDismiss()) router.dismissAll();
  router.replace('/');
}
