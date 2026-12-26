import * as Crypto from 'expo-crypto';

import type { ShotRequest } from '@/local/jobs';
import { choiceFor } from '@/lib/board';
import { givenFrom } from '@/lib/library';
import { dressed, videoPrompt, type PlannedShot } from '@/lib/story';
import { shotPrice } from '@/lib/videoModels';
import { choiceOf, filmChoice, shotChoice, useChoices } from '@/state/choices';
import { useLibrary } from '@/state/library';

import { useCatalogue } from './queries';
import { useFilm, useSequence, useStory, useVideoModels } from './timeline';

export type StillRequest = ShotRequest & { still: string };

/**
 * How each planned shot becomes video from its still, and what it costs.
 * `plan` is null for a shot with no still, or while the models are loading.
 */
export function useShotPlan(id: string) {
  const film = useFilm(id).data;
  const story = useStory(id).data;
  const sequence = useSequence(id).data?.sequence;
  const catalogue = useCatalogue().data;
  const models = useVideoModels();
  const library = useLibrary((s) => s.items);
  const picks = useChoices();

  const director = catalogue?.director_styles.find((d) => d.id === film?.director);
  const tier = catalogue?.tiers.find((t) => t.id === director?.tier);
  const ratio = sequence?.primary.length ? sequence.canvas.aspect_ratio : film?.aspect_ratio;

  const plan = (planned: PlannedShot): { request: StillRequest; cost: number | null; name: string } | null => {
    const { still } = planned.shot;
    if (!film || !story || !catalogue || !models.data || !ratio || !still) return null;
    const { model: picked, resolution: size } = choiceOf(picks, filmChoice(id));
    const { seconds, audio: sound } = choiceOf(picks, shotChoice(planned.shot.id));
    const choice = choiceFor(models.data.models, tier, catalogue.tiers, planned, ratio, { model: picked, resolution: size, seconds, audio: sound });
    if (!choice) return null;
    const { model, duration_s, aspect_ratio, resolution, audio } = choice;
    return {
      name: models.data.models.find((m) => m.id === model)?.name ?? model,
      request: {
        ...choice,
        id: Crypto.randomUUID(),
        prompt: videoPrompt(dressed(story, givenFrom(film.cast, library)), planned, film.language, 'picture'),
        still,
        shot_id: planned.shot.id,
        // Where it lands is worked out from the story when it is done.
        place: { mode: 'append', clip_id: '' },
      },
      cost: shotPrice(models.data.entries.find((e) => e.id === model), { seconds: duration_s, resolution, ratio: aspect_ratio, audio }),
    };
  };
  return { plan, loading: models.isPending, offline: models.isError };
}
