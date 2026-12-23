import type { LucideIcon } from 'lucide-react-native';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { color, radius, space } from '@/design/tokens';

import { ScalePressable } from './Pressable';
import { Text } from './Text';

type Props = {
  title: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary';
  icon?: LucideIcon;
  /** Shown on the right, for a step forward. */
  trailingIcon?: LucideIcon;
  loading?: boolean;
  disabled?: boolean;
  accessibilityHint?: string;
};

export function Button({ title, onPress, variant = 'primary', icon: Icon, trailingIcon: Trailing, loading, disabled, accessibilityHint }: Props) {
  const primary = variant === 'primary';
  const ink = primary ? color.textOnAccent : color.text;
  return (
    <ScalePressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: disabled || loading, busy: loading }}
      haptic={primary ? 'medium' : 'light'}
      onPress={onPress}
      disabled={disabled || loading}
      style={[styles.base, primary ? styles.primary : styles.secondary]}
    >
      {loading ? (
        <ActivityIndicator color={ink} />
      ) : (
        <View style={styles.row}>
          {Icon ? <Icon size={18} strokeWidth={2.2} color={ink} /> : null}
          <Text variant="headline" style={{ color: ink }}>
            {title}
          </Text>
          {Trailing ? <Trailing size={18} strokeWidth={2.2} color={ink} /> : null}
        </View>
      )}
    </ScalePressable>
  );
}

const styles = StyleSheet.create({
  base: { height: 54, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.xxl },
  primary: { backgroundColor: color.accent },
  secondary: { backgroundColor: color.surfaceRaised, borderWidth: StyleSheet.hairlineWidth, borderColor: color.hairlineStrong },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
});
