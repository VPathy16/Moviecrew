import { Text as RNText, type TextProps, type TextStyle } from 'react-native';

import { color, font, type as typeScale } from '@/design/tokens';
import { scriptOf } from '@/lib/lettering';

type Variant = keyof typeof typeScale;
type Tone = 'primary' | 'secondary' | 'tertiary' | 'accent' | 'onAccent' | 'danger';

const tones: Record<Tone, string> = {
  primary: color.text,
  secondary: color.textSecondary,
  tertiary: color.textTertiary,
  accent: color.accent,
  onAccent: color.textOnAccent,
  danger: color.danger,
};

const POSTER = new Set<Variant>(['hero', 'title', 'cardTitle', 'button']);

/** Poster lettering for some words: tall capitals, or a face that has their script. */
export function lettering(words: string): TextStyle {
  const script = scriptOf(words);
  if (script === 'tamil') return { fontFamily: font.displayTamil };
  // The phone's own face, at its heaviest, for scripts we don't ship one for.
  if (script === 'other') return { fontFamily: undefined, fontWeight: '900' };
  return { fontFamily: font.display, textTransform: 'uppercase' };
}

const wordsIn = (children: unknown): string => (Array.isArray(children) ? children.map(wordsIn).join('') : typeof children === 'string' ? children : '');

export type AppTextProps = TextProps & {
  variant?: Variant;
  tone?: Tone;
};

export function Text({ variant = 'body', tone = 'primary', style, ...rest }: AppTextProps) {
  return (
    <RNText
      maxFontSizeMultiplier={POSTER.has(variant) ? 1.2 : 1.5}
      {...rest}
      style={[typeScale[variant], POSTER.has(variant) && lettering(wordsIn(rest.children)), { color: tones[tone] }, style]}
    />
  );
}
