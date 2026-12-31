import * as Crypto from 'expo-crypto';
import { AppState } from 'react-native';

import type { FilmItem } from '@/api/schema';
import { withReferences, type Kind } from '@/lib/library';
import { takesInline } from '@/lib/motion';
import { canvasResolution, newClip, type Placement } from '@/lib/sequence';
import { toFrames } from '@/lib/timeline';
import { landing, plannedShots } from '@/lib/story';
import type { VideoJobRequest } from '@/lib/videoJobs';
import { openingFromSheetPrompt } from '@/lib/board';
import { downloadHeaders, drawPicture, pollVideo, submitVideo } from '@/providers/openrouter';
import { modelLink, refuse, removeObject, uploadLink } from '@/providers/storage';

import { getTimeline, listFilms, mendRemakes, notify, placeClip, serial } from './films';
import { openRouterKey, useKeys } from './keys';
import { asDataUrl, downloadVideo, keepPicture, movementDataUrl, pictureUri, probeDuration, saveDataUrl, uploadVideo, type Part } from './media';
import { readDoc, writeDoc } from './store';
import { editShot, getStory } from './story';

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
  /** The planned shot's still, by its picture's name, when the video starts on it. */
  still?: string;
  /**
   * The planned shot's storyboard sheet, by its picture's name. With
   * `opening` unset it goes as the first reference and the model follows it;
   * with `opening` set, the model can only start on a frame, so the sheet's
   * first panel is drawn as one (once, and kept as the shot's still).
   */
  sheet?: string;
  opening?: boolean;
  last_frame?: string;
  reference?: string;
  /** Library pictures to keep to, when no frame is pinned. */
  cast?: { uri: string; name: string; kind: Kind }[];
  /** A video the model follows: already at a web address, or on the phone (all of it when `part` is null). */
  motion?: { url: string } | { media_id: string; part: Part | null };
  task?: 'generate' | 'edit';
  place: Placement;
  shot_id?: string;
};

export type Job = FilmItem & {
  kind: 'video';
  /** `queued` waits its turn on the phone; nothing has been sent or paid for yet. */
  status: 'queued' | 'submitting' | 'running' | 'complete' | 'failed';
  job_id?: string;
  /** `cast` is kept only for a shot that follows a sheet, whose prompt numbers the faces after it. */
  request: Omit<ShotRequest, 'first_frame' | 'last_frame' | 'reference' | 'motion'>;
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
  openRouterKey();
  const existing = (await listJobs(film)).find((j) => j.id === request.id);
  // A shot that was refused can be sent again; one that was accepted never is.
  if (existing && existing.status !== 'failed') return existing;
  const job = newJob(request, 'submitting');
  const { motion } = request;
  if (motion && 'media_id' in motion && !takesInline(request.model)) job.upload = `phone/${request.id}.mp4`;
  await saveJob(film, job);
  try {
    return await send(film, job, request);
  } catch (e) {
    await saveJob(film, await clearUpload({ ...job, status: 'failed', error: messageOf(e) }));
    throw new Error(messageOf(e));
  } finally {
    wake();
  }
}

const messageOf = (e: unknown) => (e instanceof Error && e.message ? e.message : 'OpenRouter refused this shot.');

function newJob(request: ShotRequest, status: Job['status']): Job {
  const { first_frame: _f, last_frame: _l, reference: _r, cast, motion: _m, ...rest } = request;
  const kept = rest.sheet && !rest.opening && cast?.length ? { ...rest, cast } : rest;
  return {
    id: request.id,
    kind: 'video',
    status,
    prompt: request.prompt,
    model: request.model,
    duration_s: request.duration_s,
    created: Date.now() / 1000,
    place: request.place,
    shot_id: request.shot_id ?? '',
    request: kept,
  };
}

/** Hands the shot to OpenRouter and keeps the job id it answers with. */
async function send(film: string, job: Job, request: ShotRequest): Promise<Job> {
  const { last_frame, reference, cast = [], motion, sheet } = request;
  const still = sheet && request.opening ? await openingOf(film, request) : request.still;
  const first_frame = request.first_frame ?? (still && pictureUri(still));
  const follows = sheet && !request.opening;
  const body: VideoJobRequest = {
    model: request.model,
    // A sheet's prompt already says which picture is which.
    prompt: follows ? request.prompt : withReferences(request.prompt, cast),
    duration: request.duration_s,
    aspect_ratio: request.aspect_ratio,
    resolution: request.resolution,
    generate_audio: request.audio,
    first_frame: first_frame ? await asDataUrl(first_frame) : undefined,
    last_frame: last_frame ? await asDataUrl(last_frame) : undefined,
    references: await Promise.all([...(follows ? [pictureUri(sheet)] : []), ...(reference ? [reference] : []), ...cast.map((c) => c.uri)].map(asDataUrl)),
    motion: motion && ('url' in motion ? motion.url : await sendMotion(motion, job.upload)),
    task: request.task,
  };
  const sent: Job = { ...job, status: 'running', job_id: await submitVideo(openRouterKey(), body) };
  await saveJob(film, sent);
  return sent;
}

/** The shot's still, else its sheet's first panel drawn as a frame and kept as the still. */
async function openingOf(film: string, request: ShotRequest) {
  const shot = plannedShots(await getStory(film)).find((p) => p.shot.id === request.shot_id)?.shot;
  if (shot?.still && shot.sheet === request.sheet) return shot.still;
  const drawn = await drawPicture(openRouterKey(), openingFromSheetPrompt(), [await asDataUrl(pictureUri(request.sheet!))], request.aspect_ratio);
  const still = Crypto.randomUUID();
  await keepPicture(still, await saveDataUrl(`still-${request.shot_id ?? request.id}`, drawn));
  if (request.shot_id && shot?.sheet === request.sheet) await editShot(film, request.shot_id, { still });
  return still;
}

/* ---- several shots at once ------------------------------------------------- */

/** OpenRouter holds the price of every running shot against the balance, so only a few run together. */
const AT_ONCE = 2;

/** Line up planned shots that start on their sheets or stills. They are sent as earlier ones finish, while the app is open. */
export async function queueShots(film: string, requests: readonly ShotRequest[]) {
  openRouterKey();
  for (const request of requests) await saveJob(film, newJob(request, 'queued'));
  wake();
}

/** Forget the shots that haven't been sent. */
export function dropQueue(film: string) {
  return serial(`jobs:${film}`, async () => {
    await writeDoc(jobsKey(film), (await listJobs(film)).filter((j) => j.status !== 'queued'));
    notify(film, 'jobs');
  });
}

/** Sends waiting shots while there is room. */
async function feed() {
  for (const film of await listFilms()) {
    for (const waiting of (await listJobs(film.id)).filter((j) => j.status === 'queued')) {
      const running = (await Promise.all((await listFilms()).map((f) => listJobs(f.id)))).flat().filter((j) => j.status === 'running' || j.status === 'submitting').length;
      if (running >= AT_ONCE) return;
      // Dropped by the person since the list was read.
      if (!(await listJobs(film.id)).some((j) => j.id === waiting.id)) continue;
      const job: Job = { ...waiting, status: 'submitting' };
      await saveJob(film.id, job);
      try {
        await send(film.id, job, job.request);
      } catch (e) {
        const status = (e as { status?: number | null }).status;
        // Running shots hold part of the balance until they end, so this one may fit then.
        if (status === 402 && running) {
          await saveJob(film.id, waiting);
          return;
        }
        await saveJob(film.id, { ...job, status: 'failed', error: messageOf(e) });
        // No credit or a refused key would refuse every other shot too.
        if (status === 401 || status === 402 || status === 403) await dropQueue(film.id);
      }
    }
  }
}

/** The address of a video on the phone: a private link in the person's storage, or the video itself in the request. */
async function sendMotion({ media_id, part }: { media_id: string; part: Part | null }, object?: string) {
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

/** A shot made again from its words, at a length of its own. An edit covers the same video as the clip, so it keeps the clip's trim. */
const isRemake = ({ request }: Job) => request.place.mode === 'take' && request.task !== 'edit';

/** Collect a finished job: download, measure, place. Safe to run twice. */
async function finish(film: string, job: Job, url: string, cost: number | null) {
  const key = openRouterKey();
  const uri = await downloadVideo(job.id, url, downloadHeaders(key, url));
  const { rate, primary } = (await getTimeline(film)).sequence;
  const seconds = (await probeDuration(uri)) ?? job.request.duration_s;
  const frames = Math.max(1, toFrames(seconds, rate));
  const clipId = `gen-${job.id}`;
  const landed = landing(plannedShots(await getStory(film)), primary, job.request.shot_id, job.request.place);
  const place = isRemake(job) ? { ...landed, whole: true } : landed;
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
    if (useKeys.getState().openrouter) await feed();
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

/** What the app was in the middle of when it last closed: shots it never heard back about, and recordings still in storage. */
async function clearLeftovers() {
  for (const film of await listFilms()) {
    const jobs = await listJobs(film.id);
    await mendRemakes(film.id, jobs.filter((j) => j.status === 'complete' && isRemake(j)).map((j) => j.id));
    for (const job of jobs) {
      if (job.status === 'submitting') {
        const error = 'MovieCrew closed while sending this shot. Check OpenRouter before trying again.';
        await saveJob(film.id, await clearUpload({ ...job, status: 'failed', error }));
        continue;
      }
      if (!job.upload || job.status === 'running') continue;
      const cleared = await clearUpload(job);
      if (cleared !== job) await saveJob(film.id, cleared);
    }
  }
}

/** Called once at launch. Jobs started before the app closed are picked up here. */
export function startRunner() {
  void clearLeftovers().finally(wake);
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
