import { useEffect, type ReactNode } from 'react';
import { StyleSheet, View, type ViewStyle } from 'react-native';
import { GestureDetector, usePanGesture, usePinchGesture, useRotationGesture, useSimultaneousGestures } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { color } from '@/design/tokens';
import { fittedSize, sameFraming, settle, type Framing } from '@/lib/edits';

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

/**
 * A clip's picture in the film's frame, moved, sized and turned by fingers.
 * It follows them on the UI thread and reports once they have all left. The
 * sums are those of the saved film (Placed.kt and Placed.swift).
 */
export function Picture({ stage, shape, framing, filmFit, filter, adjusting, onFraming, children }: Props) {
  /** Where the fingers have it, before it is settled on straight or centred. */
  const loose = useSharedValue(framing);
  const touching = useSharedValue(0);
  const key = JSON.stringify(framing);

  // Follow edits made elsewhere, but never fight the fingers.
  useEffect(() => {
    if (!touching.get()) loose.set(JSON.parse(key) as Framing);
  }, [key, loose, touching]);

  const enabled = onFraming !== undefined;
  const report = (next: Framing) => {
    if (!sameFraming(next, framing)) onFraming?.(next);
  };
  const down = () => {
    'worklet';
    if (!touching.get()) loose.set(settle(loose.get()));
    touching.set(touching.get() + 1);
  };
  const up = () => {
    'worklet';
    touching.set(Math.max(0, touching.get() - 1));
    if (touching.get()) return;
    loose.set(settle(loose.get()));
    scheduleOnRN(report, loose.get());
  };
  const { width, height } = stage;
  const pan = usePanGesture({
    enabled,
    onActivate: down,
    onDeactivate: up,
    minPointers: adjusting ? 1 : 2,
    averageTouches: true,
    onUpdate: (e) => {
      'worklet';
      const f = loose.get();
      loose.set({ ...f, x: f.x + e.changeX / width, y: f.y + e.changeY / height });
    },
  });
  const pinch = usePinchGesture({
    enabled,
    onActivate: down,
    onDeactivate: up,
    onUpdate: (e) => {
      'worklet';
      const f = loose.get();
      // What is between the fingers stays there.
      const x = e.focalX / width - 0.5;
      const y = e.focalY / height - 0.5;
      loose.set({ ...f, scale: f.scale * e.scaleChange, x: x + (f.x - x) * e.scaleChange, y: y + (f.y - y) * e.scaleChange });
    },
  });
  const twist = useRotationGesture({
    enabled,
    onActivate: down,
    onDeactivate: up,
    onUpdate: (e) => {
      'worklet';
      const f = loose.get();
      loose.set({ ...f, angle: f.angle + (e.rotationChange * 180) / Math.PI });
    },
  });
  const fingers = useSimultaneousGestures(pan, pinch, twist);

  const placed = useAnimatedStyle(() => {
    const f = settle(loose.get());
    const size = fittedSize(shape, { width, height }, f, filmFit);
    return {
      width: size.width,
      height: size.height,
      left: (width - size.width) / 2,
      top: (height - size.height) / 2,
      transform: [
        { translateX: f.x * width },
        { translateY: f.y * height },
        { rotate: `${f.turns * 90 + f.angle}deg` },
        { scaleX: f.flip ? -f.scale : f.scale },
        { scaleY: f.scale },
      ],
    };
  });
  const upright = useAnimatedStyle(() => ({ opacity: touching.get() && settle(loose.get()).x === 0 ? 1 : 0 }));
  const level = useAnimatedStyle(() => ({ opacity: touching.get() && settle(loose.get()).y === 0 ? 1 : 0 }));

  return (
    <GestureDetector gesture={fingers}>
      <View style={styles.stage} collapsable={false}>
        <View style={[StyleSheet.absoluteFill, { filter }]}>
          <Animated.View style={[styles.picture, placed]}>{children}</Animated.View>
        </View>
        {adjusting ? <View pointerEvents="none" style={styles.edge} /> : null}
        <Animated.View pointerEvents="none" style={[styles.guide, { left: width / 2 - 1, top: 0, bottom: 0, width: 2 }, upright]} />
        <Animated.View pointerEvents="none" style={[styles.guide, { top: height / 2 - 1, left: 0, right: 0, height: 2 }, level]} />
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  stage: { ...StyleSheet.absoluteFill, overflow: 'hidden' },
  picture: { position: 'absolute' },
  edge: { ...StyleSheet.absoluteFill, borderWidth: 2, borderColor: color.accent },
  guide: { position: 'absolute', backgroundColor: color.accent },
});
