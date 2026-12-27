import type { LucideIcon } from 'lucide-react-native';
import { StyleSheet, View } from 'react-native';

import { color, radius, space } from '@/design/tokens';

import { ScalePressable } from '../Pressable';
import { Text } from '../Text';

type Props = { icon: LucideIcon; label: string; onPress: () => void; tone?: 'default' | 'danger' | 'accent'; disabled?: boolean; hint?: string; /** What it sits on: a coloured block, or a black panel. */ ground?: 'block' | 'raised' };

/** An editing tool: icon over a short label, as in a phone editor's toolbar. */
export function ToolButton({ icon: Icon, label, onPress, tone = 'default', disabled, hint, ground = 'block' }: Props) {
  const ink = tone === 'danger' ? color.danger : tone === 'accent' ? color.textOnAccent : color.text;
  return (
    <ScalePressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled }}
      onPress={onPress}
      disabled={disabled}
      pressScale={0.92}
      style={styles.tool}
    >
      <View style={[styles.icon, ground === 'raised' && styles.iconRaised, tone === 'accent' && styles.iconAccent]}>
        <Icon size={22} strokeWidth={2.2} color={ink} />
      </View>
      <Text variant="caption" numberOfLines={1} style={{ color: color.text }}>
        {label}
      </Text>
    </ScalePressable>
  );
}

const styles = StyleSheet.create({
  tool: { alignItems: 'center', gap: space.xs, minWidth: 64 },
  icon: {
    width: 54,
    height: 54,
    borderRadius: radius.lg,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.ink,
  },
  iconRaised: { backgroundColor: color.surfaceRaised },
  iconAccent: { backgroundColor: color.accent },
});
