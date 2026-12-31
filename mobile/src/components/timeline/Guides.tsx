import { StyleSheet } from 'react-native';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';

import { color } from '@/design/tokens';
import { settle, type Placed } from '@/lib/edits';

type Props = { stage: { width: number; height: number }; loose: SharedValue<Placed>; touching: SharedValue<number> };

/** Lines down and across the middle of the frame, shown while something held by fingers sits on them. */
export function Guides({ stage, loose, touching }: Props) {
  const upright = useAnimatedStyle(() => ({ opacity: touching.get() && settle(loose.get()).x === 0 ? 1 : 0 }));
  const level = useAnimatedStyle(() => ({ opacity: touching.get() && settle(loose.get()).y === 0 ? 1 : 0 }));
  return (
    <>
      <Animated.View pointerEvents="none" style={[styles.guide, { left: stage.width / 2 - 1, top: 0, bottom: 0, width: 2 }, upright]} />
      <Animated.View pointerEvents="none" style={[styles.guide, { top: stage.height / 2 - 1, left: 0, right: 0, height: 2 }, level]} />
    </>
  );
}

const styles = StyleSheet.create({ guide: { position: 'absolute', backgroundColor: color.accent } });
