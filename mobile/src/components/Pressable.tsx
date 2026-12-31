import * as Haptics from 'expo-haptics';
import { Platform, Pressable as RNPressable, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';

import { motion } from '@/design/tokens';

const AnimatedPressable = Animated.createAnimatedComponent(RNPressable);

export type HapticKind = 'none' | 'light' | 'selection' | 'medium';

export type ScalePressableProps = Omit<PressableProps, 'style'> & {
  style?: StyleProp<ViewStyle>;
  haptic?: HapticKind;
  /** How far it shrinks while held; 1 turns the effect off. */
  pressScale?: number;
};

function fire(kind: HapticKind) {
  if (kind === 'none' || Platform.OS === 'web') return;
  if (kind === 'selection') void Haptics.selectionAsync();
  else void Haptics.impactAsync(kind === 'medium' ? Haptics.ImpactFeedbackStyle.Medium : Haptics.ImpactFeedbackStyle.Light);
}

/** The one pressable every control is built on: a spring scale and a haptic tick. */
export function ScalePressable({
  haptic = 'light',
  pressScale = motion.pressScale,
  onPressIn,
  onPressOut,
  onPress,
  style,
  disabled,
  ...rest
}: ScalePressableProps) {
  const scale = useSharedValue(1);
  const animated = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));

  return (
    <AnimatedPressable
      {...rest}
      disabled={disabled}
      onPressIn={(e) => {
        scale.set(withSpring(pressScale, motion.press));
        onPressIn?.(e);
      }}
      onPressOut={(e) => {
        scale.set(withSpring(1, motion.press));
        onPressOut?.(e);
      }}
      onPress={(e) => {
        fire(haptic);
        onPress?.(e);
      }}
      style={[style, animated, disabled && { opacity: 0.4 }]}
    />
  );
}
