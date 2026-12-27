import type { Clip } from '../api/schema.ts';

/**
 * What can be done to one clip besides cutting it: how its picture sits in
 * the film's frame, its speed, its loudness and its colours. The preview
 * and the saved film are both worked out from here, so they agree. Pure
 * (edits.test.ts).
 */

export type Framing = {
  /** How the untouched picture meets the frame: filling it, or whole with bars. Null follows the film. */
  fit: 'cover' | 'contain' | null;
  /** Quarter turns clockwise. The picture is fitted to the frame again after each. */
  turns: number;
  /** Degrees clockwise on top of the turns, without fitting again. */
  angle: number;
  /** Size, as a multiple of the fitted picture. */
  scale: number;
  /** How far the picture's middle is from the frame's, in frame widths and heights. */
  x: number;
  y: number;
  /** Mirrored left to right, before it is turned. */
  flip: boolean;
};

/** Each as CSS filters count them: 1 leaves the picture alone, and 0 for warmth. */
export type Colour = { brightness: number; contrast: number; saturation: number; warmth: number };

export const FRAMING: Framing = { fit: null, turns: 0, angle: 0, scale: 1, x: 0, y: 0, flip: false };
export const COLOUR: Colour = { brightness: 1, contrast: 1, saturation: 1, warmth: 0 };

export const SCALE = { min: 0.2, max: 6 } as const;
export const SPEED = { min: 0.25, max: 4 } as const;
export const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const;
/** The loudest a clip can be made, as a multiple of its own sound. */
export const VOLUME_MAX = 2;

export const framingOf = (clip: Pick<Clip, 'framing'>): Framing => ({ ...FRAMING, ...clip.framing });
export const colourOf = (clip: Pick<Clip, 'colour'>): Colour => ({ ...COLOUR, ...clip.colour });
export const speedOf = (clip: Pick<Clip, 'speed'>) => clip.speed ?? 1;

/** Loudness as a multiple; 0 when the clip is muted. */
export const volumeOf = (clip: Pick<Clip, 'mute' | 'gain_db'>) => (clip.mute ? 0 : Math.min(VOLUME_MAX, 10 ** (clip.gain_db / 20)));

/** A loudness as the studio's format keeps it. Silence is a mute, so the loudness before it isn't lost. */
export function volumePatch(volume: number) {
  if (volume < 0.01) return { mute: true };
  return { mute: false, gain_db: Math.abs(volume - 1) < 0.005 ? 0 : 20 * Math.log10(Math.min(VOLUME_MAX, volume)) };
}

/* ---- the picture in the frame ------------------------------------------- */

type Size = { width: number; height: number };

/** The size the untouched picture is drawn at, before its scale, turn and move. `turns` changes which way round it is fitted. */
export function fittedSize(picture: Size, frame: Size, framing: Pick<Framing, 'fit' | 'turns'>, filmFit: string): Size {
  'worklet';
  const sideways = framing.turns % 2 === 1;
  const across = frame.width / (sideways ? picture.height : picture.width);
  const down = frame.height / (sideways ? picture.width : picture.height);
  const by = (framing.fit ?? filmFit) === 'contain' ? Math.min(across, down) : Math.max(across, down);
  return { width: picture.width * by, height: picture.height * by };
}

/** The untouched picture's box in the frame, and what moves it to its place: a view's style, for the preview. */
export function placedStyle(picture: Size, frame: Size, framing: Framing, filmFit: string) {
  'worklet';
  const size = fittedSize(picture, frame, framing, filmFit);
  return {
    width: size.width,
    height: size.height,
    left: (frame.width - size.width) / 2,
    top: (frame.height - size.height) / 2,
    transform: [
      { translateX: framing.x * frame.width },
      { translateY: framing.y * frame.height },
      { rotate: `${framing.turns * 90 + framing.angle}deg` },
      { scaleX: framing.flip ? -framing.scale : framing.scale },
      { scaleY: framing.scale },
    ],
  };
}

const within = (n: number, low: number, high: number) => {
  'worklet';
  return Math.min(high, Math.max(low, n));
};

/** What fingers can move, size and turn: a clip's picture or a title. */
export type Placed = Pick<Framing, 'x' | 'y' | 'scale' | 'angle'>;

/** Settles what fingers left: sizes and places in range, and near enough to straight or centred made exact. */
export function settle<T extends Placed>(f: T): T {
  'worklet';
  // An angle past half a turn is the same picture the other way round.
  const angle = f.angle - 360 * Math.round(f.angle / 360);
  const straight = 90 * Math.round(angle / 90);
  const near = (n: number, to: number, slack: number) => (Math.abs(n - to) < slack ? to : n);
  return {
    ...f,
    angle: near(angle, straight, 3),
    scale: near(within(f.scale, SCALE.min, SCALE.max), 1, 0.02),
    x: near(within(f.x, -1.5, 1.5), 0, 0.015),
    y: near(within(f.y, -1.5, 1.5), 0, 0.015),
  };
}

/** A quarter turn clockwise. */
export const turned = (f: Framing): Framing => ({ ...f, turns: (f.turns + 1) % 4 });

/** Mirrored as seen on the screen, so a turned picture leans the other way afterwards. */
export const mirrored = (f: Framing): Framing => ({ ...f, flip: !f.flip, turns: (4 - f.turns) % 4, angle: f.angle === 0 ? 0 : -f.angle });

/** Fills the frame, or shows the whole picture, starting again from the middle. */
export const refitted = (f: Framing, fit: 'cover' | 'contain'): Framing => ({ ...f, fit, scale: 1, x: 0, y: 0, angle: 0 });

export const sameFraming = (a: Framing, b: Framing) => (Object.keys(FRAMING) as (keyof Framing)[]).every((k) => a[k] === b[k]);

/* ---- colours ------------------------------------------------------------- */

export const LOOKS: readonly { name: string; colour: Colour }[] = [
  { name: 'None', colour: COLOUR },
  { name: 'Vivid', colour: { brightness: 1.02, contrast: 1.12, saturation: 1.4, warmth: 0 } },
  { name: 'Golden', colour: { brightness: 1.05, contrast: 1.04, saturation: 1.2, warmth: 0.35 } },
  { name: 'Faded', colour: { brightness: 1.1, contrast: 0.8, saturation: 0.75, warmth: 0.1 } },
  { name: 'Moody', colour: { brightness: 0.82, contrast: 1.25, saturation: 0.8, warmth: 0 } },
  { name: 'Black and white', colour: { brightness: 1, contrast: 1.12, saturation: 0, warmth: 0 } },
  { name: 'Old film', colour: { brightness: 1.02, contrast: 0.95, saturation: 0.6, warmth: 0.75 } },
];

export const sameColour = (a: Colour, b: Colour) => (Object.keys(COLOUR) as (keyof Colour)[]).every((k) => Math.abs(a[k] - b[k]) < 0.005);

/** Red, green and blue, each from the old three and a constant: three rows of four, for colours from 0 to 1. */
export type ColourMatrix = readonly number[];

const IDENTITY: ColourMatrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

/** `after` applied to what `before` gives. */
function chain(after: ColourMatrix, before: ColourMatrix): ColourMatrix {
  return after.map((_, i) => {
    const row = Math.floor(i / 4) * 4;
    const column = i % 4;
    const sum = [0, 1, 2].reduce((s, k) => s + after[row + k]! * before[k * 4 + column]!, 0);
    return column === 3 ? sum + after[row + 3]! : sum;
  });
}

/** The colours as a CSS filter for the preview, in the order they are applied. Undefined when they change nothing. */
export function colourFilters(c: Colour) {
  if (sameColour(c, COLOUR)) return undefined;
  const [b, k, s, w] = [c.brightness, c.contrast, c.saturation, c.warmth].map((n) => n.toFixed(3));
  return `brightness(${b}) contrast(${k}) saturate(${s}) sepia(${w})`;
}

/** The same filters as one matrix, by the formulas in the W3C's Filter Effects. Null when they change nothing. */
export function colourMatrix(c: Colour): ColourMatrix | null {
  if (sameColour(c, COLOUR)) return null;
  const b = c.brightness;
  const k = c.contrast;
  const shift = 0.5 - k / 2;
  const s = c.saturation;
  const w = 1 - c.warmth;
  return [
    [b, 0, 0, 0, 0, b, 0, 0, 0, 0, b, 0],
    [k, 0, 0, shift, 0, k, 0, shift, 0, 0, k, shift],
    [
      0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s, 0,
      0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s, 0,
      0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s, 0,
    ],
    [
      0.393 + 0.607 * w, 0.769 - 0.769 * w, 0.189 - 0.189 * w, 0,
      0.349 - 0.349 * w, 0.686 + 0.314 * w, 0.168 - 0.168 * w, 0,
      0.272 - 0.272 * w, 0.534 - 0.534 * w, 0.131 + 0.869 * w, 0,
    ],
  ].reduce<ColourMatrix>((sofar, step) => chain(step, sofar), IDENTITY);
}
