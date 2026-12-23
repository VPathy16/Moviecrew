import { AppState } from 'react-native';

import type { FilmItem } from '@/api/schema';
import { canvasResolution, newClip, type Placement } from '@/lib/sequence';
import { toFrames } from '@/lib/timeline';
import { landing, plannedShots } from '@/lib/story';
import type { VideoJobRequest } from '@/lib/videoJobs';
import { downloadHeaders, pollVideo, submitVideo } from '@/providers/openrouter';

import { getTimeline, listFilms, notify, placeClip, serial } from './films';
import { openRouterKey } from './keys';
import { asDataUrl, downloadVideo, movementDataUrl, probeDuration } from './media';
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
  /** A movement to copy: already at a web address, or part of a video on the phone. */
  motion?: { url: string } | { media_id: string; start: number; end: number; ratio: string };
  task?: 'generate' | 'edit';
  place: Placement;
  shot_id?: string;
};

export type Job = FilmItem & {
  kind: 'video';
  status: 'submitting' | 'running' | 'complete' | 'failed';
  job_id?: string;
  request: Omit<ShotRequest, 'first_frame' | 'last_frame' | 'reference' | 'motion'>;
  cost?: number | null;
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
  const { first_frame, last_frame, reference, motion, ...kept } = request;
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
  await saveJob(film, job);
  try {
    const body: VideoJobRequest = {
      model: request.model,
      prompt: request.prompt,
      duration: request.duration_s,
      aspect_ratio: request.aspect_ratio,
      resolution: request.resolution,
      generate_audio: request.audio,
      first_frame: first_frame ? await asDataUrl(first_frame) : undefined,
      last_frame: last_frame ? await asDataUrl(last_frame) : undefined,
      reference: reference ? await asDataUrl(reference) : undefined,
      motion: motion && ('url' in motion ? motion.url : await movementDataUrl(motion.media_id, motion.start, motion.end, motion.ratio)),
      task: request.task,
    };
    job = { ...job, status: 'running', job_id: await submitVideo(key, body) };
  } catch (e) {
    job = { ...job, status: 'failed', error: e instanceof Error ? e.message : 'OpenRouter refused this shot.' };
  }
  await saveJob(film, job);
  wake();
  if (job.status === 'failed') throw new Error(job.error ?? 'OpenRouter refused this shot.');
  return job;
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
  await saveJob(film, { ...job, status: 'complete', placed_clip_id: clipId, duration_s: seconds, cost });
}

async function check(film: string, job: Job) {
  if (!job.job_id) return;
  try {
    const result = await pollVideo(openRouterKey(), job.job_id);
    if (result.state === 'running') return;
    if (result.state === 'failed') return saveJob(film, { ...job, status: 'failed', error: result.error });
    await finish(film, job, result.url, result.cost);
  } catch (e) {
    // A dropped connection is retried on the next pass; a refused key or a lost job is reported.
    const status = (e as { status?: number | null }).status;
    if (status === 401 || status === 404) {
      await saveJob(film, { ...job, status: 'failed', error: e instanceof Error ? e.message : 'This shot was lost.' });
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

/** Called once at launch. Jobs started before the app closed are picked up here. */
export function startRunner() {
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
