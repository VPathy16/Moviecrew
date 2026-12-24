/**
 * Design tokens. Every colour, size and duration in the app comes from here,
 * so a screen never carries a literal value of its own.
 *
 * The look is a dark screening room: near-black surfaces, hairline borders,
 * MovieCrew coral as the one accent, an editorial serif for titles and Inter
 * for everything you operate.
 */

export const color = {
  bg: '#0B0B0D',
  surface: '#141417',
  surfaceRaised: '#1C1C21',
  surfacePressed: '#24242A',
  hairline: 'rgba(255,255,255,0.08)',
  hairlineStrong: 'rgba(255,255,255,0.16)',
  scrim: 'rgba(11,11,13,0.72)',
  /** Bars that float over scrolling content; Android draws no blur behind them. */
  bar: 'rgba(11,11,13,0.95)',

  text: '#F4F4F6',
  textSecondary: '#A3A3AD',
  textTertiary: '#6E6E78',
  textOnAccent: '#1A0B06',

  accent: '#F27656',
  accentPressed: '#E0613F',
  accentSoft: 'rgba(242,118,86,0.14)',

  success: '#4ED48A',
  warning: '#FFC53D',
  danger: '#FF5A5F',
} as const;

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
export const gutter = space.xl;

export const radius = {
  sm: 8,
  md: 12,
  lg: 16,
  xl: 22,
  pill: 999,
} as const;

export const font = {
  display: 'InstrumentSerif_400Regular',
  displayItalic: 'InstrumentSerif_400Regular_Italic',
  regular: 'Inter_400Regular',
  medium: 'Inter_500Medium',
  semibold: 'Inter_600SemiBold',
} as const;

export const type = {
  hero: { fontFamily: font.display, fontSize: 40, lineHeight: 44, letterSpacing: -0.4 },
  title: { fontFamily: font.display, fontSize: 30, lineHeight: 34, letterSpacing: -0.2 },
  cardTitle: { fontFamily: font.display, fontSize: 24, lineHeight: 28 },
  headline: { fontFamily: font.semibold, fontSize: 17, lineHeight: 22, letterSpacing: -0.2 },
  body: { fontFamily: font.regular, fontSize: 15, lineHeight: 21 },
  bodyStrong: { fontFamily: font.medium, fontSize: 15, lineHeight: 21 },
  caption: { fontFamily: font.regular, fontSize: 13, lineHeight: 18 },
  label: { fontFamily: font.medium, fontSize: 12, lineHeight: 16, letterSpacing: 0.6 },
  numeric: { fontFamily: font.semibold, fontSize: 15, lineHeight: 20, fontVariant: ['tabular-nums'] as const },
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
