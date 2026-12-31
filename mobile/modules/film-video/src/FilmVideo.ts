import { requireNativeModule, type NativeModule } from 'expo';

export type ExportClip = {
  uri: string;
  start: number;
  end: number | null;
  mute: boolean;
  /** True fills the frame and crops the overhang; false fits with bars. */
  cover: boolean;
  speed?: number;
  /** A multiple of the clip's own loudness. */
  volume?: number;
  /** The picture's place in the frame, as lib/edits.ts describes a Framing. */
  turns?: number;
  angle?: number;
  scale?: number;
  x?: number;
  y?: number;
  flip?: boolean;
  /** Three rows of four, for colours from 0 to 1; null leaves them alone. */
  colour?: readonly number[] | null;
};

/** A picture or flat colour over the film. src/lib/layers.ts works out where it is; the phones only draw it. */
export type ExportLayer = {
  /** Moments of [seconds, opacity, x in frame widths, scale, share of the left side cut away]. Between two, everything changes evenly. */
  keys: number[][];
  /** Fills the frame. */
  colour?: string;
  uri?: string;
  /** Placed and coloured as the clip with this index is. */
  clip?: number;
  /** Otherwise its size in the film's pixels, its middle's place from the frame's in frame widths and heights, and its turn. */
  width?: number;
  height?: number;
  x?: number;
  y?: number;
  angle?: number;
};

/** A song under the film, in seconds. */
export type ExportMusic = { uri: string; start: number; length: number; volume: number; fade: number };

/** Sizes are in units of the film's frame when its shorter side is 1080. `pitch` is the space between lines, by type size. */
export type TitleRequest = {
  text: string;
  /** file: URI of the typeface; null for the phone's own. */
  font: string | null;
  size: number;
  pitch: number;
  ink: string;
  ground: string | null;
  shadow: boolean;
  maxWidth: number;
  /** Pixels to a unit. */
  detail: number;
};

export type ExportRequest = {
  /** Times in seconds; a null end plays to the end of the file. */
  clips: ExportClip[];
  layers?: ExportLayer[];
  music?: ExportMusic | null;
  /** file: URI the finished MP4 is written to. */
  output: string;
  width: number;
  height: number;
  videoBitrate: number;
  /** Store a portrait picture upright, for readers that ignore Android's rotate flag. iOS always does. */
  upright?: boolean;
};

declare class FilmVideoModule extends NativeModule<{ onExportProgress: (event: { fraction: number }) => void }> {
  frameAt(uri: string, seconds: number, maxSide: number | null, quality: number): Promise<string>;
  exportFilm(request: ExportRequest): Promise<string>;
  cancelExport(): Promise<void>;
  drawTitle(request: TitleRequest): Promise<{ uri: string; width: number; height: number }>;
  cutOut(uri: string, output: string, ground: string): Promise<boolean>;
  saveToGallery(uri: string, name: string): Promise<void>;
}

const native = requireNativeModule<FilmVideoModule>('FilmVideo');

/** A JPEG still of the exact frame at `seconds`; `maxSide` scales it down. */
export function frameAt(uri: string, seconds: number, options: { maxSide?: number; quality: number }) {
  return native.frameAt(uri, seconds, options.maxSide ?? null, options.quality);
}

/** Joins the clips into one MP4 and returns its file: URI. One export runs at a time. */
export async function exportFilm(request: ExportRequest, onProgress: (fraction: number) => void) {
  const subscription = native.addListener('onExportProgress', ({ fraction }) => onProgress(fraction));
  try {
    return await native.exportFilm(request);
  } catch (e) {
    // The platforms describe codec failures for engineers; keep that in the cause.
    if (isCancelled(e) || (e as { code?: unknown }).code === 'ERR_EXPORT_BUSY') throw e;
    throw new Error('Your phone stopped before the video was finished. Close other apps and try again.', { cause: e });
  } finally {
    subscription.remove();
  }
}

/** Makes a picture's flat green or magenta ground see-through and writes a PNG. False when there is no such ground. */
export const cutOut = (uri: string, output: string, ground: 'green' | 'magenta') => native.cutOut(uri, output, ground);

/** Draws words onto a see-through picture and returns its file: URI and size in units. */
export const drawTitle = (request: TitleRequest) => native.drawTitle(request);

export const cancelExport = () => native.cancelExport();

export const saveToGallery = (uri: string, name: string) => native.saveToGallery(uri, name);

export const isCancelled = (error: unknown) => (error as { code?: unknown } | null)?.code === 'ERR_EXPORT_CANCELLED';
