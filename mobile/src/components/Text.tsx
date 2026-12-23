import { Text as RNText, type TextProps } from 'react-native';

import { color, type as typeScale } from '@/design/tokens';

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

export type AppTextProps = TextProps & {
  variant?: Variant;
  tone?: Tone;
  /** Upper-case small labels; the variant keeps its tracking. */
  caps?: boolean;
};

export function Text({ variant = 'body', tone = 'primary', caps, style, ...rest }: AppTextProps) {
  return (
    <RNText
      maxFontSizeMultiplier={1.6}
      {...rest}
      style={[typeScale[variant], { color: tones[tone] }, caps && { textTransform: 'uppercase' }, style]}
    />
  );
}
