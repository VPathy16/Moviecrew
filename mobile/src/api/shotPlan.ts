import * as Crypto from 'expo-crypto';

import type { ShotRequest } from '@/local/jobs';
import { choiceFor, SHEET_CAST, sheetLayout, sheetVideoPrompt } from '@/lib/board';
import { castItems, givenFrom, takesReferences } from '@/lib/library';
import { pictureUri } from '@/local/media';
import { PICTURE_USD } from '@/providers/openrouter';
import { dressed, videoPrompt, type PlannedShot, type Story } from '@/lib/story';
import { shotPrice } from '@/lib/videoModels';
import { choiceOf, filmChoice, shotChoice, useChoices } from '@/state/choices';
import { useLibrary } from '@/state/library';

import { useCatalogue } from './queries';
import { useFilm, useSequence, useStory, useVideoModels } from './timeline';

/** The faces that go with a sheet: the shot's people who have a picture, a few at most. */
export function sheetCast(story: Story, planned: PlannedShot, cast: ReturnType<typeof castItems>): NonNullable<ShotRequest['cast']> {
  return planned.shot.character_ids
    .flatMap((ref) => {
      const item = cast.find((c) => c.ref === ref)?.item;
      const name = story.characters.find((c) => c.id === ref)?.name ?? item?.name ?? '';
      return item?.picture && item.kind === 'person' ? [{ uri: pictureUri(item.picture), name, kind: item.kind }] : [];
    })
    .slice(0, SHEET_CAST);
}

/**
 * How each planned shot becomes video from its sheet (or an older version's
 * still), and what it costs. `plan` is null for a shot with neither, or
 * while the models are loading.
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

  const plan = (planned: PlannedShot): { request: ShotRequest; cost: number | null; name: string } | null => {
    const { still, sheet } = planned.shot;
    if (!film || !story || !catalogue || !models.data || !ratio || !(sheet || still)) return null;
    const { model: picked, resolution: size } = choiceOf(picks, filmChoice(id));
    const { seconds, audio: sound } = choiceOf(picks, shotChoice(planned.shot.id));
    const choice = choiceFor(models.data.models, tier, catalogue.tiers, planned, ratio, { model: picked, resolution: size, seconds, audio: sound });
    if (!choice) return null;
    const { model, duration_s, aspect_ratio, resolution, audio } = choice;
    const words = videoPrompt(dressed(story, givenFrom(film.cast, library)), planned, film.language, 'picture');
    const follows = Boolean(sheet) && takesReferences({ id: model });
    const faces = follows ? sheetCast(story, planned, castItems(film.cast, library)) : [];
    const from: Partial<ShotRequest> = !sheet
      ? { still, prompt: words }
      : follows
        ? { sheet, cast: faces, prompt: sheetVideoPrompt(words, sheetLayout(planned.shot.seconds, ratio), duration_s, faces) }
        : { sheet, opening: true, prompt: words };
    // A model that only starts on a frame gets the sheet's first panel drawn first, unless it already was.
    const opening = sheet && !follows && !still ? PICTURE_USD : 0;
    const price = shotPrice(models.data.entries.find((e) => e.id === model), { seconds: duration_s, resolution, ratio: aspect_ratio, audio });
    return {
      name: models.data.models.find((m) => m.id === model)?.name ?? model,
      request: {
        ...choice,
        prompt: words,
        ...from,
        id: Crypto.randomUUID(),
        shot_id: planned.shot.id,
        // Where it lands is worked out from the story when it is done.
        place: { mode: 'append', clip_id: '' },
      },
      cost: price == null ? null : price + opening,
    };
  };
  return { plan, loading: models.isPending, offline: models.isError };
}
