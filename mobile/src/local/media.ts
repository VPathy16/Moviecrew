import { Directory, File, Paths } from 'expo-file-system';
import { createVideoPlayer } from 'expo-video';
import * as VideoThumbnails from 'expo-video-thumbnails';

/**
 * Video and picture files on the phone: finished shots downloaded into the
 * app's documents, frames grabbed from them for extensions and filmstrips.
 * The browser build uses media.web.ts.
 */

const videos = new Directory(Paths.document, 'moviecrew', 'media');
const frames = new Directory(Paths.cache, 'moviecrew-frames');

const ensure = (dir: Directory) => {
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
};

export function mediaUri(mediaId: string) {
  return new File(videos, `${mediaId}.mp4`).uri;
}

export async function downloadVideo(mediaId: string, url: string, headers?: Record<string, string>) {
  ensure(videos);
  const file = await File.downloadFileAsync(url, new File(videos, `${mediaId}.mp4`), { headers, idempotent: true });
  return file.uri;
}

export function removeMedia(mediaId: string) {
  const file = new File(videos, `${mediaId}.mp4`);
  if (file.exists) file.delete();
}

/** The video's length in seconds, measured by the phone's player; null if it can't tell within 10 s. */
export function probeDuration(uri: string): Promise<number | null> {
  return new Promise((resolve) => {
    const player = createVideoPlayer({ uri });
    const done = (value: number | null) => {
      clearTimeout(timer);
      subscription.remove();
      player.release();
      resolve(value && Number.isFinite(value) && value > 0 ? value : null);
    };
    const subscription = player.addListener('sourceLoad', ({ duration }) => done(duration));
    const timer = setTimeout(() => done(player.duration || null), 10_000);
  });
}

/** A still of the video at `seconds`, as a file on the phone. */
export async function grabFrame(uri: string, seconds: number, quality = 0.92) {
  const { uri: still } = await VideoThumbnails.getThumbnailAsync(uri, { time: Math.max(0, Math.round(seconds * 1000)), quality });
  return still;
}

/** A small still for a filmstrip tile, cached by media and second. */
export async function filmstripTile(mediaId: string, second: number) {
  ensure(frames);
  const cached = new File(frames, `${mediaId}-${second}.jpg`);
  if (cached.exists) return cached.uri;
  const still = new File(await grabFrame(mediaUri(mediaId), second + 0.5, 0.5));
  still.move(cached, { overwrite: true });
  return cached.uri;
}

/** A picture file as a data: URL, the form providers accept for frames. */
export async function asDataUrl(uri: string) {
  if (uri.startsWith('data:')) return uri;
  return `data:image/jpeg;base64,${await new File(uri).base64()}`;
}

/** Keep a data: URL picture (a drawn starting frame) as a file. */
export async function saveDataUrl(name: string, dataUrl: string) {
  ensure(frames);
  const comma = dataUrl.indexOf(',');
  const file = new File(frames, `${name}.${dataUrl.slice(5, comma).includes('png') ? 'png' : 'jpg'}`);
  if (file.exists) file.delete();
  file.create();
  await file.write(dataUrl.slice(comma + 1), { encoding: 'base64' });
  return file.uri;
}
