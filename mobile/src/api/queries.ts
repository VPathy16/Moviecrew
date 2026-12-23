import { useMutation, useQuery } from '@tanstack/react-query';

import { request } from './client';
import { catalogueSchema, planStartSchema, planStatusSchema, projectListSchema, type Catalogue } from './schema';
import snapshot from './catalogue.snapshot.json';

/**
 * The catalogue changes rarely, so the app ships a snapshot of it and shows
 * that at once; the live copy (with live prices) replaces it when it
 * arrives. Regenerate the snapshot with `npm run snapshot` after changing
 * moviecrew/catalogue.py.
 */
const bundled: Catalogue = catalogueSchema.parse(snapshot);

export const queryKeys = {
  catalogue: ['catalogue'] as const,
  projects: ['projects'] as const,
  plan: (id: string) => ['plan', id] as const,
};

export function useCatalogue() {
  return useQuery({
    queryKey: queryKeys.catalogue,
    queryFn: ({ signal }) => request('/api/catalogue', catalogueSchema, { signal }),
    placeholderData: bundled,
    staleTime: 10 * 60_000,
  });
}

export function useProjects() {
  return useQuery({
    queryKey: queryKeys.projects,
    queryFn: ({ signal }) => request('/api/projects', projectListSchema, { signal }),
    select: (data) => data.projects,
  });
}

export type NewFilmRequest = {
  concept: string;
  language: string;
  target_duration_s: number;
  catalogue: { genre: string; format: string; director: string };
};

export function useStartFilm() {
  return useMutation({
    mutationFn: (body: NewFilmRequest) =>
      request('/api/plan', planStartSchema, { method: 'POST', body }),
  });
}

/** Plan progress, polled while the crew is still writing. */
export function usePlan(id: string) {
  return useQuery({
    queryKey: queryKeys.plan(id),
    queryFn: ({ signal }) => request(`/api/session/${encodeURIComponent(id)}/plan`, planStatusSchema, { signal }),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === 'complete' || status === 'failed' ? false : 1500;
    },
  });
}
