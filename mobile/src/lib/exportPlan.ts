import type { Sequence } from '../api/schema.ts';

import { colourMatrix, colourOf, framingOf, speedOf, volumeOf, type ColourMatrix, type Framing } from './edits.ts';
import { covers, musicLength, titleKeys, MUSIC_FADE, type Key, type Title } from './layers.ts';
import { activeTake, clipStarts, toSeconds } from './timeline.ts';

/** What an export will make, worked out from the timeline. Pure, so it is tested in node (exportPlan.test.ts). */

export type Quality = 'standard' | 'high' | 'best';

/** Bits per pixel per frame for H.264; the usual range runs from about 0.1 to 0.3. */
const BITS_PER_PIXEL: Record<Quality, number> = { standard: 0.1, high: 0.18, best: 0.3 };
const FPS = 24;
const AUDIO_BITRATE = 192_000;

const even = (n: number) => Math.round(n / 2) * 2;

/** The film's frame in pixels: the resolution is the shorter side, and encoders want even numbers. */
export function exportSize(aspectRatio: string, resolution: string) {
  const [w = 16, h = 9] = aspectRatio.split(':').map(Number);
  const short = Number.parseInt(resolution, 10);
  return w >= h ? { width: even((short * w) / h), height: even(short) } : { width: even(short), height: even((short * h) / w) };
}

/** A picture over the film: a flat colour, the last frame of a clip placed as that clip is, or a title. */
export type PlannedLayer = { keys: Key[] } & ({ kind: 'colour'; colour: string } | { kind: 'still'; from: number } | { kind: 'title'; title: Title });

export type ExportPlan = {
  /** Seconds inside each video. A null end plays to the end of the file. */
  clips: (Omit<Framing, 'fit'> & {
    mediaId: string;
    start: number;
    end: number | null;
    mute: boolean;
    speed: number;
    volume: number;
    cover: boolean;
    colour: ColourMatrix | null;
  })[];
  /** The first is drawn first. */
  layers: PlannedLayer[];
  /** In seconds. `length` is how much of the song is heard and `fade` how long it takes to come and go. */
  music: { mediaId: string; start: number; length: number; volume: number; fade: number } | null;
  width: number;
  height: number;
  videoBitrate: number;
  seconds: number;
  /** A guess at the file's size, for the person and the free-space check. */
  bytes: number;
};

export function exportPlan(
  sequence: Sequence,
  media: Readonly<Record<string, { frames?: number | null } | null | undefined>>,
  choice: { resolution: string; quality: Quality },
): ExportPlan {
  const { width, height } = exportSize(sequence.canvas.aspect_ratio, choice.resolution);
  const videoBitrate = Math.round(width * height * FPS * BITS_PER_PIXEL[choice.quality]);
  const { total } = clipStarts(sequence.primary);
  const seconds = toSeconds(total, sequence.rate);
  const { music } = sequence;
  const heard = music ? musicLength(music, seconds) : 0;
  return {
    clips: sequence.primary.map((clip) => {
      const take = activeTake(clip);
      const { fit, ...framing } = framingOf(clip);
      const volume = volumeOf(clip);
      const length = media[take.media_id]?.frames;
      return {
        mediaId: take.media_id,
        start: toSeconds(take.source_in, sequence.rate),
        // The measured length is rounded to frames, so an untrimmed end is left to the file itself.
        end: length != null && take.source_out >= length ? null : toSeconds(take.source_out, sequence.rate),
        mute: volume === 0,
        volume,
        speed: speedOf(clip),
        ...framing,
        cover: (fit ?? sequence.canvas.fit) !== 'contain',
        colour: colourMatrix(colourOf(clip)),
      };
    }),
    layers: [
      ...covers(sequence.primary),
      ...(sequence.titles ?? []).map((title): PlannedLayer => ({ kind: 'title', title, keys: titleKeys(title, total) })).filter((l) => l.keys.length),
    ],
    music:
      music && music.volume > 0 && heard > 0
        ? { mediaId: music.media_id, start: music.start, length: heard, volume: music.volume, fade: music.fade ? Math.min(MUSIC_FADE, heard / 2) : 0 }
        : null,
    width,
    height,
    videoBitrate,
    seconds,
    bytes: Math.round(((videoBitrate + AUDIO_BITRATE) * seconds) / 8),
  };
}

/** "8.4 MB", "1.2 GB". */
export function fileSize(bytes: number) {
  const mb = bytes / 1_000_000;
  if (mb >= 1000) return `${(mb / 1000).toFixed(1)} GB`;
  return mb >= 10 ? `${Math.round(mb)} MB` : `${Math.max(0.1, mb).toFixed(1)} MB`;
}

/** A file name people can recognise in their gallery. */
export function exportName(title: string, stamp: number) {
  const words = title.replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim().slice(0, 40).trim().replace(/ /g, '-');
  const when = new Date(stamp);
  const two = (n: number) => String(n).padStart(2, '0');
  const time = `${when.getFullYear()}${two(when.getMonth() + 1)}${two(when.getDate())}-${two(when.getHours())}${two(when.getMinutes())}${two(when.getSeconds())}`;
  return `${words || 'MovieCrew'}-${time}`;
}
