import { useMutation, useQuery } from '@tanstack/react-query';

import { listExports } from '@/local/exports';
import { commit, getFilm, getTimeline, step } from '@/local/films';
import { listJobs, startShot, type ShotRequest } from '@/local/jobs';
import { getStory } from '@/local/story';
import type { Command } from '@/lib/sequence';
import { videoModelsFrom } from '@/lib/videoModels';

import { useVideoCatalogue } from './queries';
import type { SequenceState } from './schema';

/**
 * What the timeline screens read and write, all on the phone. Queries are
 * refreshed when the store reports a change (see the root layout), so a
 * shot that lands while a screen is open appears without a reload.
 */

export const timelineKeys = {
  film: (id: string) => ['film', id] as const,
  sequence: (id: string) => ['sequence', id] as const,
  items: (id: string) => ['items', id] as const,
  exports: (id: string) => ['exports', id] as const,
  story: (id: string) => ['story', id] as const,
};

export function useFilm(id: string) {
  return useQuery({ queryKey: timelineKeys.film(id), queryFn: () => getFilm(id) });
}

export function useSequence(id: string) {
  return useQuery({ queryKey: timelineKeys.sequence(id), queryFn: () => getTimeline(id) });
}

export function useFilmItems(id: string) {
  return useQuery({ queryKey: timelineKeys.items(id), queryFn: () => listJobs(id) });
}

export function useExports(id: string) {
  return useQuery({ queryKey: timelineKeys.exports(id), queryFn: () => listExports(id) });
}

/** The film's story, or null when it hasn't been written. */
export function useStory(id: string) {
  return useQuery({ queryKey: timelineKeys.story(id), queryFn: () => getStory(id) });
}

export function useVideoModels() {
  const catalogue = useVideoCatalogue();
  return { ...catalogue, data: catalogue.data ? { models: videoModelsFrom(catalogue.data), entries: catalogue.data } : undefined };
}

export function useEdit(id: string) {
  return useMutation({
    mutationFn: ({ commands, label, base }: { commands: Command[]; label: string; base: SequenceState | undefined }) =>
      commit(id, base?.revision ?? null, commands, label),
  });
}

/** Steps back through the edits, or forward again. */
export function useStep(id: string) {
  return useMutation({ mutationFn: (way: 'undo' | 'redo') => step(id, way) });
}

export function useStartShot(id: string) {
  return useMutation({ mutationFn: (request: ShotRequest) => startShot(id, request) });
}
