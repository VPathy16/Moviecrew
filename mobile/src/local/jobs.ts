import { AppState } from 'react-native';

import type { FilmItem } from '@/api/schema';
import { withReferences, type Kind } from '@/lib/library';
import { takesInline } from '@/lib/motion';
import { canvasResolution, newClip, type Placement } from '@/lib/sequence';
import { toFrames } from '@/lib/timeline';
import { landing, plannedShots } from '@/lib/story';
import type { VideoJobRequest } from '@/lib/videoJobs';
import { downloadHeaders, pollVideo, submitVideo } from '@/providers/openrouter';
import { modelLink, refuse, removeObject, uploadLink } from '@/providers/storage';

import { getTimeline, listFilms, notify, placeClip, serial } from './films';
import { openRouterKey, useKeys } from './keys';
import { asDataUrl, downloadVideo, movementDataUrl, probeDuration, uploadVideo } from './media';
import { readDoc, writeDoc } from './store';
import { getStory } from './story';

/**
 * Generation jobs. A shot is started at OpenRouter from the phone; the job
 * id is saved at once, so the shot is never lost if the app closes. While
 * the app is open a runner checks running jobs every few seconds; a
 * finished one is downloaded, measured and put on the timeline where it
 * was asked for (before or after a clip, or at the end).
 */

export type ShotRequest = {
  id: string;
  prompt: string;
  model: string;
  duration_s: number;
  aspect_ratio: string;
  resolution: string;
  audio: boolean;
  /** Picture files on the phone, sent as frames or a reference. */
  first_frame?: string;
  last_frame?: string;
  reference?: string;
  /** Library pictures to keep to, when no frame is pinned. */
  cast?: { uri: string; name: string; kind: Kind }[];
  /** A video the model follows: already at a web address, or on the phone (all of it when `part` is null). */
  motion?: { url: string } | { media_id: string; part: { start: number; end: number; ratio: string } | null };
  task?: 'generate' | 'edit';
  place: Placement;
  shot_id?: string;
};

export type Job = FilmItem & {
  kind: 'video';
  status: 'submitting' | 'running' | 'complete' | 'failed';
  job_id?: string;
  request: Omit<ShotRequest, 'first_frame' | 'last_frame' | 'reference' | 'cast' | 'motion'>;
  cost?: number | null;
  /** The recording in the person's storage, deleted once the shot is done. */
  upload?: string;
};

const POLL_MS = 5000;
const jobsKey = (film: string) => `jobs-${film}`;

export async function listJobs(film: string) {
  return (await readDoc<Job[]>(jobsKey(film))) ?? [];
}

function saveJob(film: string, job: Job) {
  return serial(`jobs:${film}`, async () => {
    const jobs = await listJobs(film);
    const i = jobs.findIndex((j) => j.id === job.id);
    await writeDoc(jobsKey(film), i < 0 ? [...jobs, job] : jobs.map((j) => (j.id === job.id ? job : j)));
    notify(film, 'jobs');
  });
}

/** Start one shot. Resolves once OpenRouter has accepted it (or refused it). */
export async function startShot(film: string, request: ShotRequest): Promise<Job> {
  const key = openRouterKey();
  const existing = (await listJobs(film)).find((j) => j.id === request.id);
  // A shot that was refused can be sent again; one that was accepted never is.
  if (existing && existing.status !== 'failed') return existing;
  const { first_frame, last_frame, reference, cast = [], motion, ...kept } = request;
  let job: Job = {
    id: request.id,
    kind: 'video',
    status: 'submitting',
    prompt: request.prompt,
    model: request.model,
    duration_s: request.duration_s,
    created: Date.now() / 1000,
    place: request.place,
    shot_id: request.shot_id ?? '',
    request: kept,
  };
  if (motion && 'media_id' in motion && !takesInline(request.model)) job.upload = `phone/${request.id}.mp4`;
  await saveJob(film, job);
  try {
    const body: VideoJobRequest = {
      model: request.model,
      prompt: withReferences(request.prompt, cast),
      duration: request.duration_s,
      aspect_ratio: request.aspect_ratio,
      resolution: request.resolution,
      generate_audio: request.audio,
      first_frame: first_frame ? await asDataUrl(first_frame) : undefined,
      last_frame: last_frame ? await asDataUrl(last_frame) : undefined,
      references: await Promise.all([...(reference ? [reference] : []), ...cast.map((c) => c.uri)].map(asDataUrl)),
      motion: motion && ('url' in motion ? motion.url : await sendMotion(motion, job.upload)),
      task: request.task,
    };
    job = { ...job, status: 'running', job_id: await submitVideo(key, body) };
  } catch (e) {
    job = { ...job, status: 'failed', error: e instanceof Error ? e.message : 'OpenRouter refused this shot.' };
  }
  if (job.status === 'failed') job = await clearUpload(job);
  await saveJob(film, job);
  wake();
  if (job.status === 'failed') throw new Error(job.error ?? 'OpenRouter refused this shot.');
  return job;
}

/** The address of a video on the phone: a private link in the person's storage, or the video itself in the request. */
async function sendMotion({ media_id, part }: { media_id: string; part: { start: number; end: number; ratio: string } | null }, object?: string) {
  if (!object) {
    if (!part) throw new Error('This model needs a trimmed video.');
    return movementDataUrl(media_id, part);
  }
  const keys = useKeys.getState().storage;
  if (!keys) throw new Error('Add your Cloudflare storage in Settings to use this model with videos on your phone.');
  const status = await uploadVideo(media_id, part, uploadLink(keys, object));
  if (status < 200 || status > 299) refuse(status);
  return modelLink(keys, object);
}

/** Deletes the job's recording from storage. When that fails the job remembers it for the next launch. */
async function clearUpload(job: Job): Promise<Job> {
  const keys = useKeys.getState().storage;
  if (!job.upload || !keys) return job;
  try {
    await removeObject(keys, job.upload);
    return { ...job, upload: undefined };
  } catch {
    return job;
  }
}

/** Collect a finished job: download, measure, place. Safe to run twice. */
async function finish(film: string, job: Job, url: string, cost: number | null) {
  const key = openRouterKey();
  const uri = await downloadVideo(job.id, url, downloadHeaders(key, url));
  const { rate, primary } = (await getTimeline(film)).sequence;
  const seconds = (await probeDuration(uri)) ?? job.request.duration_s;
  const frames = Math.max(1, toFrames(seconds, rate));
  const clipId = `gen-${job.id}`;
  const place = landing(plannedShots(await getStory(film)), primary, job.request.shot_id, job.request.place);
  await placeClip(
    film,
    newClip(clipId, job.id, 0, frames, job.request.shot_id ?? ''),
    place,
    { aspect_ratio: job.request.aspect_ratio, resolution: canvasResolution(job.request.resolution) },
    { [job.id]: { frames, duration_s: seconds } },
  );
  await saveJob(film, await clearUpload({ ...job, status: 'complete', placed_clip_id: clipId, duration_s: seconds, cost }));
}

async function check(film: string, job: Job) {
  if (!job.job_id) return;
  try {
    const result = await pollVideo(openRouterKey(), job.job_id);
    if (result.state === 'running') return;
    if (result.state === 'failed') return await saveJob(film, await clearUpload({ ...job, status: 'failed', error: result.error }));
    await finish(film, job, result.url, result.cost);
  } catch (e) {
    // A dropped connection is retried on the next pass; a refused key or a lost job is reported.
    const status = (e as { status?: number | null }).status;
    if (status === 401 || status === 404) {
      await saveJob(film, await clearUpload({ ...job, status: 'failed', error: e instanceof Error ? e.message : 'This shot was lost.' }));
    }
  }
}

/* ---- the runner ----------------------------------------------------------- */

let timer: ReturnType<typeof setTimeout> | null = null;
let busy = false;

async function pass() {
  if (busy) return;
  busy = true;
  try {
    for (const film of await listFilms()) {
      for (const job of await listJobs(film.id)) {
        if (job.status === 'running') await check(film.id, job);
      }
    }
  } finally {
    busy = false;
  }
}

function schedule() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    void pass().finally(schedule);
  }, POLL_MS);
}

/** Check now, then keep checking while the app is in front. */
export function wake() {
  void pass();
  schedule();
}

/** Recordings that couldn't be deleted when their shot finished. */
async function clearLeftovers() {
  for (const film of await listFilms()) {
    for (const job of await listJobs(film.id)) {
      if (!job.upload || job.status === 'running') continue;
      const cleared = await clearUpload(job);
      if (cleared !== job) await saveJob(film.id, cleared);
    }
  }
}

/** Called once at launch. Jobs started before the app closed are picked up here. */
export function startRunner() {
  void clearLeftovers();
  wake();
  const sub = AppState.addEventListener('change', (state) => {
    if (state === 'active') wake();
    else if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  });
  return () => {
    sub.remove();
    if (timer) clearTimeout(timer);
  };
}

/** Hide a failed job from the timeline. */
export async function dismissJob(film: string, id: string) {
  const job = (await listJobs(film)).find((j) => j.id === id);
  if (job) await saveJob(film, { ...job, status: 'failed', dismissed: true });
}
