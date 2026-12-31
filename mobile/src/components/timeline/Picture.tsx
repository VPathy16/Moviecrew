import type { ReactNode } from 'react';
import { StyleSheet, View, type ViewStyle } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';

import { color } from '@/design/tokens';
import { placedStyle, settle, type Framing, type Placed } from '@/lib/edits';

import { Guides } from './Guides';
import { useFingers } from './useFingers';

type Size = { width: number; height: number };
type Props = {
  /** The film's frame on the screen. */
  stage: Size;
  /** The size the video plays at. Only its proportions matter. */
  shape: Size;
  framing: Framing;
  filmFit: string;
  filter: ViewStyle['filter'];
  adjusting: boolean;
  onFraming?: (framing: Framing) => void;
  children: ReactNode;
};

/** A clip's picture in the film's frame, moved, sized and turned by fingers. The sums are those of the saved film (Placed.kt and Placed.swift). */
export function Picture({ stage, shape, framing, filmFit, filter, adjusting, onFraming, children }: Props) {
  const { gesture, loose, touching } = useFingers({ value: framing, stage, fingers: adjusting ? 1 : 2, onDone: onFraming });
  const { width, height } = stage;
  const placed = useAnimatedStyle(() => placedStyle(shape, { width, height }, settle(loose.get()), filmFit));

  return (
    <GestureDetector gesture={gesture}>
      <View style={styles.stage} collapsable={false}>
        <View style={[StyleSheet.absoluteFill, { filter }]}>
          <Animated.View style={[styles.picture, placed]}>{children}</Animated.View>
        </View>
        {adjusting ? <View pointerEvents="none" style={styles.edge} /> : null}
        <Guides stage={stage} loose={loose as unknown as SharedValue<Placed>} touching={touching} />
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  stage: { ...StyleSheet.absoluteFill, overflow: 'hidden' },
  picture: { position: 'absolute' },
  edge: { ...StyleSheet.absoluteFill, borderWidth: 2, borderColor: color.accent },
});
