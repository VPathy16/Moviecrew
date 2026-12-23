import { useMutation, useQuery } from '@tanstack/react-query';

import { createFilm, listFilms, type NewFilm } from '@/local/films';
import { shotPrice } from '@/lib/videoModels';
import { videoCatalogue } from '@/providers/openrouter';

import snapshot from './catalogue.snapshot.json';
import { catalogueSchema, type Catalogue } from './schema';

/**
 * The genres, formats and director styles ship with the app (regenerate
 * the snapshot with `npm run snapshot` after changing moviecrew/catalogue.py).
 * Tier prices are refreshed from OpenRouter's public catalogue when online.
 */
const bundled: Catalogue = catalogueSchema.parse(snapshot);

export const queryKeys = {
  catalogue: ['catalogue'] as const,
  films: ['films'] as const,
  videoCatalogue: ['video-catalogue'] as const,
};

export function useVideoCatalogue() {
  return useQuery({ queryKey: queryKeys.videoCatalogue, queryFn: ({ signal }) => videoCatalogue(signal), staleTime: 15 * 60_000 });
}

export function useCatalogue() {
  const live = useVideoCatalogue();
  return useQuery({
    queryKey: [...queryKeys.catalogue, live.dataUpdatedAt],
    queryFn: () => {
      const entries = live.data ?? [];
      const tiers = bundled.tiers.map((t) => {
        const price = shotPrice(
          entries.find((e) => e.id === t.model),
          { seconds: 1, resolution: t.resolution, ratio: '16:9', audio: t.audio },
        );
        return price ? { ...t, usd_per_second: Math.round(price * 10_000) / 10_000, price_is_live: true } : t;
      });
      return { ...bundled, tiers };
    },
    placeholderData: bundled,
    staleTime: Infinity,
  });
}

export function useFilms() {
  return useQuery({ queryKey: queryKeys.films, queryFn: listFilms });
}

export function useCreateFilm() {
  return useMutation({ mutationFn: (film: NewFilm) => createFilm(film) });
}
