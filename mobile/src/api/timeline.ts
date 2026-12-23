import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { request } from './client';
import {
  boundarySchema,
  drawnFrameSchema,
  estimateSchema,
  filmItemSchema,
  filmItemsSchema,
  projectDetailSchema,
  sequenceStateSchema,
  videoModelsSchema,
  type SequenceState,
} from './schema';

/**
 * Everything the timeline reads and writes. Edits go through `useEdit`,
 * which sends the revision it was made against; the server refuses a stale
 * one (409) and the query is refreshed, so two devices never overwrite each
 * other silently.
 */

const film = (id: string) => `/api/projects/${encodeURIComponent(id)}`;

export const timelineKeys = {
  project: (id: string) => ['project', id] as const,
  sequence: (id: string) => ['sequence', id] as const,
  items: (id: string) => ['items', id] as const,
  models: (id: string) => ['video-models', id] as const,
};

export function useProject(id: string) {
  return useQuery({
    queryKey: timelineKeys.project(id),
    queryFn: ({ signal }) => request(film(id), projectDetailSchema, { signal }),
    staleTime: 60_000,
  });
}

export function useSequence(id: string) {
  return useQuery({
    queryKey: timelineKeys.sequence(id),
    queryFn: ({ signal }) => request(`${film(id)}/sequence`, sequenceStateSchema, { signal }),
  });
}

/** Videos and exports. Polled while any of them is still being made. */
export function useFilmItems(id: string) {
  const client = useQueryClient();
  return useQuery({
    queryKey: timelineKeys.items(id),
    queryFn: async ({ signal }) => {
      const data = await request(`${film(id)}/videos`, filmItemsSchema, { signal });
      // A placed clip changes the edit: refresh it once the server reports the placement.
      const placed = data.items.filter((i) => i.placed_clip_id);
      const seq = client.getQueryData<SequenceState>(timelineKeys.sequence(id));
      if (seq && placed.some((i) => !seq.sequence.primary.some((c) => c.id === i.placed_clip_id))) {
        void client.invalidateQueries({ queryKey: timelineKeys.sequence(id) });
      }
      return data.items;
    },
    refetchInterval: (query) =>
      (query.state.data ?? []).some((i) => ['queued', 'submitting', 'running'].includes(i.status)) ? 3000 : false,
  });
}

export function useVideoModels(id: string) {
  return useQuery({
    queryKey: timelineKeys.models(id),
    queryFn: ({ signal }) => request(`${film(id)}/video-models`, videoModelsSchema, { signal }),
    staleTime: 5 * 60_000,
  });
}

export type Command = Record<string, unknown> & { op: string };

export function useEdit(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ commands, label }: { commands: Command[]; label: string }) => {
      const current = client.getQueryData<SequenceState>(timelineKeys.sequence(id));
      return request(`${film(id)}/sequence/commands`, sequenceStateSchema, {
        method: 'POST',
        body: { base_revision: current?.revision ?? 0, commands, label },
      });
    },
    onSuccess: (state) => client.setQueryData(timelineKeys.sequence(id), state),
    onError: () => void client.invalidateQueries({ queryKey: timelineKeys.sequence(id) }),
  });
}

/** Undo: restore the revision before the current one, as a new revision. */
export function useUndo(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const current = client.getQueryData<SequenceState>(timelineKeys.sequence(id));
      if (!current || current.revision < 2) throw new Error('Nothing to undo');
      return request(`${film(id)}/sequence/restore`, sequenceStateSchema, {
        method: 'POST',
        body: { base_revision: current.revision, revision: current.revision - 1 },
      });
    },
    onSuccess: (state) => client.setQueryData(timelineKeys.sequence(id), state),
    onError: () => void client.invalidateQueries({ queryKey: timelineKeys.sequence(id) }),
  });
}

export type Placement = { mode: 'append' | 'after' | 'before'; clip_id: string };

export type VideoBody = {
  request_id: string;
  shot_id: string;
  prompt: string;
  model: string;
  duration_s: number;
  aspect_ratio: string;
  resolution: string;
  audio: boolean;
  reference_mode: 'shot' | 'text';
  frame_id: string;
  end_frame_id?: string;
  anchor_position?: 'first_frame' | 'last_frame';
  place: Placement;
};

export function estimateVideo(id: string, body: VideoBody, signal?: AbortSignal) {
  return request(`${film(id)}/video-estimate`, estimateSchema, { method: 'POST', body, signal });
}

export function useStartVideo(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: VideoBody) => request(`${film(id)}/videos`, filmItemSchema, { method: 'POST', body }),
    onSuccess: () => void client.invalidateQueries({ queryKey: timelineKeys.items(id) }),
  });
}

export function boundary(id: string, body: { video_id: string; start: number; end: number; direction: 'before' | 'after' }) {
  return request(`${film(id)}/extension-boundary`, boundarySchema, { method: 'POST', body });
}

export function drawLeadIn(id: string, body: { boundary_id: string; prompt: string }) {
  return request(`${film(id)}/lead-in-start`, drawnFrameSchema, { method: 'POST', body });
}

export type ExportBody = { quality: 'standard' | 'high' | 'best'; subtitles: boolean };

export function useStartExport(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: ExportBody) => request(`${film(id)}/exports`, filmItemSchema, { method: 'POST', body }),
    onSuccess: () => void client.invalidateQueries({ queryKey: timelineKeys.items(id) }),
  });
}

