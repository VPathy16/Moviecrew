import { Check } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, withTiming } from 'react-native-reanimated';

import { color, motion, radius } from '@/design/tokens';

import { ScalePressable } from './Pressable';

type Props = {
  selected: boolean;
  onPress: () => void;
  label: string;
  hint?: string;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
};

/** A card that can be picked: an accent ring and a check badge when selected. */
export function SelectableCard({ selected, onPress, label, hint, children, style }: Props) {
  const ring = useAnimatedStyle(() => ({ opacity: withTiming(selected ? 1 : 0, { duration: motion.fast }) }), [selected]);
  return (
    <ScalePressable
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ selected, checked: selected }}
      haptic="selection"
      onPress={onPress}
      style={[styles.card, style]}
    >
      {children}
      <Animated.View pointerEvents="none" style={[styles.ring, ring]} />
      {selected ? (
        <View style={styles.badge} pointerEvents="none">
          <Check size={14} strokeWidth={3} color={color.textOnAccent} />
        </View>
      ) : null}
    </ScalePressable>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: radius.lg,
    backgroundColor: color.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairline,
    overflow: 'hidden',
  },
  ring: { ...StyleSheet.absoluteFill, borderRadius: radius.lg, borderWidth: 2, borderColor: color.accent },
  badge: {
    position: 'absolute',
    top: 12,
    right: 12,
    width: 24,
    height: 24,
    borderRadius: radius.pill,
    backgroundColor: color.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
