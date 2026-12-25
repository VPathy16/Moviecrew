import type { LucideIcon } from 'lucide-react-native';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { color, radius, space } from '@/design/tokens';

import { ScalePressable } from './Pressable';
import { Text } from './Text';

type Props = {
  title: string;
  onPress: () => void;
  /** Primary is the one thing a screen is for. The others sit beside or under it. */
  variant?: 'primary' | 'secondary' | 'cream' | 'red';
  icon?: LucideIcon;
  /** What it costs, or how much of it, said quietly after the title. */
  detail?: string;
  loading?: boolean;
  disabled?: boolean;
  accessibilityHint?: string;
};

const LOOK = {
  primary: { fill: color.marigold, ink: color.ink },
  secondary: { fill: color.surfaceRaised, ink: color.cream },
  cream: { fill: color.cream, ink: color.ink },
  red: { fill: color.vermilion, ink: color.cream },
} as const;

export function Button({ title, onPress, variant = 'primary', icon: Icon, detail, loading, disabled, accessibilityHint }: Props) {
  const primary = variant === 'primary';
  const { fill, ink } = LOOK[variant];
  return (
    <ScalePressable
      accessibilityRole="button"
      accessibilityLabel={detail ? `${title}, ${detail}` : title}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: disabled || loading, busy: loading }}
      haptic={primary ? 'medium' : 'light'}
      onPress={onPress}
      disabled={disabled || loading}
      style={[styles.base, { backgroundColor: fill }, primary && styles.primary]}
    >
      {loading ? (
        <ActivityIndicator color={ink} />
      ) : (
        <View style={styles.row}>
          {Icon ? <Icon size={primary ? 22 : 20} strokeWidth={2.4} color={ink} /> : null}
          <Text variant={primary ? 'button' : 'headline'} numberOfLines={1} style={[{ color: ink }, styles.title]}>
            {title}
          </Text>
          {detail ? (
            <Text variant="label" numberOfLines={1} style={{ color: ink }}>
              {detail}
            </Text>
          ) : null}
        </View>
      )}
    </ScalePressable>
  );
}

const styles = StyleSheet.create({
  base: { minHeight: 54, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.lg },
  primary: { minHeight: 62 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, maxWidth: '100%' },
  title: { flexShrink: 1 },
});
