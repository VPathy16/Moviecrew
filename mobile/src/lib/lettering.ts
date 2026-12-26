/**
 * How titles are set. Pure (lettering.test.ts): which typeface a script
 * needs, and how a film's title breaks into poster lines that fill a width.
 */

const TAMIL = /[\u0B80-\u0BFF]/;
/** What Anton can draw: Latin with its accents, figures and common marks. */
const LATIN_ONLY = /^[\u0000-\u024F\u1E00-\u1EFF\u2010-\u2026\u20AC\s]*$/;

export type Script = 'latin' | 'tamil' | 'other';

export const scriptOf = (text: string): Script => (TAMIL.test(text) ? 'tamil' : LATIN_ONLY.test(text) ? 'latin' : 'other');

/** Anton's advance widths as a share of the type size, capitals only. */
const WIDTHS: Record<string, number> = {
  "0": 0.494, "1": 0.331, "2": 0.494, "3": 0.494, "4": 0.494, "5": 0.494, "6": 0.494, "7": 0.494, "8": 0.494, "9": 0.494, A: 0.485, B: 0.479, C: 0.474, D: 0.493, E: 0.412, F: 0.399, G: 0.485, H: 0.499, I: 0.227, J: 0.466, K: 0.472, L: 0.397, M: 0.746, N: 0.498, O: 0.486, P: 0.472, Q: 0.494, R: 0.477, S: 0.461, T: 0.396, U: 0.474, V: 0.469, W: 0.712, X: 0.484, Y: 0.446, Z: 0.41, " ": 0.234, "'": 0.214, "’": 0.232, ".": 0.229, ",": 0.236, "-": 0.311, "!": 0.229, "?": 0.492, "&": 0.52, ":": 0.242,
};
const USUAL = 0.47;

/** Tamil in Catamaran Black: a letter or a sign beside it takes about the type size, a few take more (measured, on the wide side). */
function tamilWidth(line: string) {
  const beside = [...line].filter((c) => /\P{M}|\p{Mc}/u.test(c));
  return beside.reduce((sum, c) => sum + (c === ' ' ? 0.3 : c === 'ௌ' ? 2.2 : /[னணஞழை]/.test(c) ? 1.35 : 1), 0);
}

/** How far apart poster lines sit, as a share of the type size. Capitals can almost touch; other scripts carry marks above and below. */
export const pitchOf = (text: string) => (scriptOf(text) === 'latin' ? 1 : 1.3);

/** A line's width as a share of its type size. */
export function lineWidth(line: string) {
  const script = scriptOf(line);
  if (script === 'tamil') return tamilWidth(line);
  if (script === 'other') return [...line.replace(/\p{M}/gu, '')].length * 0.8;
  return [...line.toUpperCase()].reduce((sum, c) => sum + (WIDTHS[c] ?? USUAL), 0);
}

/** Every way to break the words into `count` lines, keeping their order. */
function breaks(words: readonly string[], count: number): string[][] {
  if (count === 1) return [[words.join(' ')]];
  return words.slice(0, words.length - count + 1).flatMap((_, i) => breaks(words.slice(i + 1), count - 1).map((rest) => [words.slice(0, i + 1).join(' '), ...rest]));
}

export type Poster = { lines: string[]; size: number };

/** The title set as large as it goes in a box, in at most `most` lines of one size. */
export function posterLines(title: string, box: { width: number; height: number; largest: number; most?: number }): Poster {
  const words = title.trim().split(/\s+/).filter(Boolean).slice(0, 9);
  if (!words.length) return { lines: [], size: 0 };
  const pitch = pitchOf(title) * 1.02;
  let best: Poster = { lines: [words.join(' ')], size: 0 };
  for (let count = 1; count <= Math.min(box.most ?? 3, words.length); count++) {
    for (const lines of breaks(words, count)) {
      const size = Math.min(box.largest, box.width / Math.max(...lines.map(lineWidth)), box.height / (count * pitch));
      if (size > best.size + 0.5) best = { lines, size: Math.floor(size) };
    }
  }
  return best;
}
