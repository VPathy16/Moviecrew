import type { LucideIcon } from 'lucide-react-native';
import { StyleSheet } from 'react-native';

import { color, radius } from '@/design/tokens';

import { ScalePressable } from './Pressable';

type Props = {
  icon: LucideIcon;
  /** Read aloud by screen readers; an icon-only control must always say what it does. */
  label: string;
  onPress: () => void;
  /** `ink` sits on a coloured block, `raised` on the black ground. */
  variant?: 'raised' | 'ink' | 'plain' | 'accent';
  size?: 'md' | 'lg';
  disabled?: boolean;
  /** Fill the icon's shape, as a play sign is. */
  solid?: boolean;
  /** The icon's colour, when it isn't cream. */
  tint?: string;
};

export function IconButton({ icon: Icon, label, onPress, variant = 'raised', size = 'md', disabled, solid, tint }: Props) {
  const large = size === 'lg';
  const box = large ? 68 : 46;
  return (
    <ScalePressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      onPress={onPress}
      disabled={disabled}
      pressScale={0.9}
      style={[styles.base, { width: box, height: box, borderRadius: large ? radius.pill : 14 }, styles[variant]]}
    >
      <Icon
        size={large ? 28 : 21}
        strokeWidth={2.3}
        fill={solid ? (tint ?? (variant === 'accent' ? color.textOnAccent : color.text)) : 'none'}
        color={tint ?? (variant === 'accent' ? color.textOnAccent : color.text)}
      />
    </ScalePressable>
  );
}

const styles = StyleSheet.create({
  base: { alignItems: 'center', justifyContent: 'center' },
  raised: { backgroundColor: color.surfaceRaised },
  ink: { backgroundColor: color.ink },
  plain: { backgroundColor: 'transparent' },
  accent: { backgroundColor: color.accent },
});
