import * as Crypto from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { create } from 'zustand';

import type { SequenceState } from '@/api/schema';
import { exportName, exportPlan, type ExportPlan, type Quality } from '@/lib/exportPlan';
import { TITLE_FRAME, type Key } from '@/lib/layers';
import { heldAt } from '@/lib/timeline';

import * as FilmVideo from '../../modules/film-video';
import { notify, serial } from './films';
import { heldFrame, mediaUri } from './media';
import { readDoc, writeDoc } from './store';
import { titlePicture } from './titles';

/**
 * Finished films. An export renders on the phone and keeps going if its
 * sheet is closed; one runs at a time. Only file names are stored, because
 * the app's folder can move when the app is updated.
 */

export type FilmExport = {
  id: string;
  name: string;
  created: number;
  resolution: string;
  quality: Quality;
  seconds: number;
  bytes: number;
};

type Running = { film: string; fraction: number };
type ExportState = { running: Running | null; failed: { film: string; message: string } | null };

export const useExportState = create<ExportState>(() => ({ running: null, failed: null }));

const folder = new Directory(Paths.document, 'moviecrew', 'exports');
const docKey = (film: string) => `exports-${film}`;
const fileOf = (item: Pick<FilmExport, 'name'>) => new File(folder, `${item.name}.mp4`);

export async function listExports(film: string) {
  return ((await readDoc<FilmExport[]>(docKey(film))) ?? []).filter((e) => fileOf(e).exists).sort((a, b) => b.created - a.created);
}

/** Pieces of an export the app was closed in the middle of. */
function clearLeftovers() {
  for (const entry of folder.list()) if (entry instanceof File && entry.name.includes('.part')) entry.delete();
}

/** Makes the pictures that go over the film: titles, and the last frames that transitions hold on. */
async function drawLayers({ layers, width, height }: ExportPlan, { sequence }: SequenceState): Promise<FilmVideo.ExportLayer[]> {
  const { rate, canvas, primary } = sequence;
  const timed = (keys: readonly Key[]) => keys.map((k) => [(k.at * rate.den) / rate.num, k.opacity, k.x, k.scale, k.cut]);
  const made: FilmVideo.ExportLayer[] = [];
  // One after another: each still opens a video.
  for (const layer of layers) {
    const keys = timed(layer.keys);
    if (layer.kind === 'colour') made.push({ keys, colour: layer.colour });
    else if (layer.kind === 'still') {
      const { mediaId, seconds } = heldAt(primary[layer.from]!, rate);
      made.push({ keys, uri: await heldFrame(mediaId, seconds), clip: layer.from });
    } else {
      const { title } = layer;
      const picture = await titlePicture(title, canvas.aspect_ratio);
      const by = (Math.min(width, height) / TITLE_FRAME) * title.scale;
      made.push({ keys, uri: picture.uri, width: picture.width * by, height: picture.height * by, x: title.x, y: title.y, angle: title.angle });
    }
  }
  return made;
}

export async function startExport(film: string, title: string, state: SequenceState, choice: { resolution: string; quality: Quality }) {
  if (useExportState.getState().running) return;
  useExportState.setState({ running: { film, fraction: 0 }, failed: null });
  try {
    const plan = exportPlan(state.sequence, state.media ?? {}, choice);
    if (!plan.clips.length) throw new Error('Add a clip to the timeline first.');
    if (plan.music && !new File(mediaUri(plan.music.mediaId)).exists) throw new Error('The song is missing from this phone. Take it off or add it again.');
    if (plan.clips.some((c) => !new File(mediaUri(c.mediaId)).exists)) throw new Error('A clip’s video is missing from this phone.');
    if (!folder.exists) folder.create({ intermediates: true, idempotent: true });
    clearLeftovers();
    if (Paths.availableDiskSpace < plan.bytes * 1.5) throw new Error('There isn’t enough free space on this phone.');

    const created = Date.now();
    const name = exportName(title, created);
    const file = fileOf({ name });
    await FilmVideo.exportFilm(
      {
        clips: plan.clips.map(({ mediaId, ...clip }) => ({ ...clip, uri: mediaUri(mediaId) })),
        layers: await drawLayers(plan, state),
        music: plan.music && { ...plan.music, uri: mediaUri(plan.music.mediaId) },
        output: file.uri,
        width: plan.width,
        height: plan.height,
        videoBitrate: plan.videoBitrate,
      },
      (fraction) => useExportState.setState({ running: { film, fraction } }),
    );
    const item: FilmExport = { id: Crypto.randomUUID(), name, created, ...choice, seconds: plan.seconds, bytes: new File(file.uri).size ?? plan.bytes };
    await serial(docKey(film), async () => writeDoc(docKey(film), [...((await readDoc<FilmExport[]>(docKey(film))) ?? []), item]));
    notify(film, 'exports');
  } catch (e) {
    if (!FilmVideo.isCancelled(e)) {
      useExportState.setState({ failed: { film, message: e instanceof Error && e.message ? e.message : 'The export failed.' } });
    }
  } finally {
    useExportState.setState({ running: null });
  }
}

export const cancelExport = () => FilmVideo.cancelExport();

export const saveExport = (item: FilmExport) => FilmVideo.saveToGallery(fileOf(item).uri, item.name);

export async function shareExport(item: FilmExport) {
  await Sharing.shareAsync(fileOf(item).uri, { mimeType: 'video/mp4', UTI: 'public.mpeg-4', dialogTitle: 'Share your film' });
}

export async function deleteExport(film: string, item: FilmExport) {
  await serial(docKey(film), async () => {
    const file = fileOf(item);
    if (file.exists) file.delete();
    await writeDoc(docKey(film), ((await readDoc<FilmExport[]>(docKey(film))) ?? []).filter((e) => e.id !== item.id));
  });
  notify(film, 'exports');
}
