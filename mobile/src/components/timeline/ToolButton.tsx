import type { LucideIcon } from 'lucide-react-native';
import { StyleSheet, View } from 'react-native';

import { color, radius, space } from '@/design/tokens';

import { ScalePressable } from '../Pressable';
import { Text } from '../Text';

type Props = { icon: LucideIcon; label: string; onPress: () => void; tone?: 'default' | 'danger' | 'accent'; disabled?: boolean };

/** An editing tool: icon over a short label, as in a phone editor's toolbar. */
export function ToolButton({ icon: Icon, label, onPress, tone = 'default', disabled }: Props) {
  const ink = tone === 'danger' ? color.danger : tone === 'accent' ? color.accent : color.text;
  return (
    <ScalePressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      disabled={disabled}
      pressScale={0.92}
      style={styles.tool}
    >
      <View style={[styles.icon, tone === 'accent' && styles.iconAccent]}>
        <Icon size={20} strokeWidth={2} color={ink} />
      </View>
      <Text variant="caption" numberOfLines={1} style={{ color: tone === 'danger' ? color.danger : color.textSecondary }}>
        {label}
      </Text>
    </ScalePressable>
  );
}

const styles = StyleSheet.create({
  tool: { alignItems: 'center', gap: space.xs, minWidth: 60 },
  icon: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairline,
  },
  iconAccent: { backgroundColor: color.accentSoft, borderColor: 'transparent' },
});
