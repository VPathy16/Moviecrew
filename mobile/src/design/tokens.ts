/**
 * Design tokens. Every colour, size and duration in the app comes from here,
 * so a screen never carries a literal value of its own.
 *
 * The look is a painted film poster: flat blocks of marigold, vermilion,
 * teal and violet on warm black, cream ink, tall Anton capitals for
 * anything that is announced and Archivo for anything you read or operate.
 */

export const color = {
  // The poster inks. A screen or card is filled with one of them, flat.
  marigold: '#F6B500',
  vermilion: '#D2271A',
  teal: '#0C4A4C',
  violet: '#5B3DB6',
  ink: '#14110C',
  cream: '#FFF6E0',

  bg: '#14110C',
  surface: '#221D15',
  surfaceRaised: '#30291E',
  surfacePressed: '#3E3628',
  hairline: 'rgba(255,246,224,0.10)',
  hairlineStrong: 'rgba(255,246,224,0.24)',
  scrim: 'rgba(20,17,12,0.72)',
  /** Bars that float over scrolling content. */
  bar: 'rgba(20,17,12,0.96)',
  /** Lines and shades drawn on a coloured block. */
  onBlock: 'rgba(20,17,12,0.22)',

  text: '#FFF6E0',
  textSecondary: '#CFC4AA',
  textTertiary: '#A99E85',
  textOnAccent: '#14110C',

  accent: '#F6B500',
  accentSoft: 'rgba(246,181,0,0.16)',

  success: '#5FCF97',
  warning: '#FFC53D',
  danger: '#FF7A66',
  dangerSoft: 'rgba(210,39,26,0.22)',
} as const;

/** Block colours in the order scenes and films take them, each with an ink that reads on it. */
export const blocks = [
  { fill: color.teal, ink: color.cream, sun: color.marigold },
  { fill: color.violet, ink: color.cream, sun: color.vermilion },
  { fill: color.vermilion, ink: color.cream, sun: color.marigold },
  { fill: color.marigold, ink: color.ink, sun: color.vermilion },
] as const;
export type Block = (typeof blocks)[number];

export const space = {
  xxs: 2,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
  huge: 48,
} as const;

/** Horizontal page margin: one value, so every screen's edges line up. */
export const gutter = space.lg;

export const radius = {
  sm: 8,
  md: 12,
  lg: 16,
  xl: 22,
  pill: 999,
} as const;

export const font = {
  display: 'Anton_400Regular',
  /** Tamil capitals do not exist and Anton has no Tamil, so Tamil titles take Catamaran at its heaviest. */
  displayTamil: 'Catamaran_900Black',
  regular: 'Archivo_400Regular',
  medium: 'Archivo_500Medium',
  semibold: 'Archivo_600SemiBold',
  bold: 'Archivo_700Bold',
} as const;

export const type = {
  hero: { fontFamily: font.display, fontSize: 44, lineHeight: 52 },
  title: { fontFamily: font.display, fontSize: 32, lineHeight: 39 },
  cardTitle: { fontFamily: font.display, fontSize: 23, lineHeight: 29 },
  button: { fontFamily: font.display, fontSize: 22, lineHeight: 28 },
  headline: { fontFamily: font.bold, fontSize: 17, lineHeight: 22 },
  body: { fontFamily: font.regular, fontSize: 16, lineHeight: 22 },
  bodyStrong: { fontFamily: font.semibold, fontSize: 16, lineHeight: 21 },
  caption: { fontFamily: font.medium, fontSize: 13, lineHeight: 18 },
  label: { fontFamily: font.bold, fontSize: 14, lineHeight: 18 },
  numeric: { fontFamily: font.bold, fontSize: 15, lineHeight: 20, fontVariant: ['tabular-nums'] as const },
} as const;

export const motion = {
  /** Spring for presses and selection: quick, no wobble. */
  press: { damping: 22, stiffness: 420, mass: 0.6 },
  /** Spring for things entering the screen. */
  enter: { damping: 26, stiffness: 220, mass: 0.9 },
  pressScale: 0.97,
  fast: 140,
  base: 220,
} as const;

/** The smallest tap target either platform's guidelines allow. */
export const hitTarget = 44;
