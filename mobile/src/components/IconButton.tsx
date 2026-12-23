import type { LucideIcon } from 'lucide-react-native';
import { StyleSheet } from 'react-native';

import { color, hitTarget, radius } from '@/design/tokens';

import { ScalePressable } from './Pressable';

type Props = {
  icon: LucideIcon;
  /** Read aloud by screen readers; an icon-only control must always say what it does. */
  label: string;
  onPress: () => void;
  variant?: 'glass' | 'plain' | 'accent';
  size?: 'md' | 'lg';
  disabled?: boolean;
};

export function IconButton({ icon: Icon, label, onPress, variant = 'glass', size = 'md', disabled }: Props) {
  const box = size === 'lg' ? 52 : 40;
  return (
    <ScalePressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={(hitTarget - box) / 2 > 0 ? (hitTarget - box) / 2 : 0}
      onPress={onPress}
      disabled={disabled}
      pressScale={0.9}
      style={[styles.base, { width: box, height: box }, styles[variant]]}
    >
      <Icon
        size={size === 'lg' ? 22 : 19}
        strokeWidth={2}
        color={variant === 'accent' ? color.textOnAccent : color.text}
      />
    </ScalePressable>
  );
}

const styles = StyleSheet.create({
  base: { alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill },
  glass: { backgroundColor: color.surfaceRaised, borderWidth: StyleSheet.hairlineWidth, borderColor: color.hairlineStrong },
  plain: { backgroundColor: 'transparent' },
  accent: { backgroundColor: color.accent },
});
