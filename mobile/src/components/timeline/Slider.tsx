import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { GestureDetector, usePanGesture, useExclusiveGestures, useTapGesture } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { color, hitTarget, radius, space } from '@/design/tokens';

import { Text } from '../Text';

const KNOB = 26;

type Props = {
  label: string;
  /** What the value reads as, such as "120%". */
  text: string;
  value: number;
  min: number;
  max: number;
  /** Where the clip is untouched. The slider catches there, and a notch marks it. */
  rest: number;
  onChange: (value: number) => void;
  /** The finger has left. */
  onDone: (value: number) => void;
};

/** A labelled slider. The knob moves on the UI thread and tells React the value as it goes. */
export function Slider({ label, text, value, min, max, rest, onChange, onDone }: Props) {
  const [width, setWidth] = useState(0);
  const room = Math.max(1, width - KNOB);
  const at = useSharedValue(0);
  const origin = useSharedValue(0);
  const dragging = useSharedValue(false);

  // Follow changes made elsewhere, but never fight the finger.
  useEffect(() => {
    if (!dragging.get()) at.set(((value - min) / (max - min)) * room);
  }, [value, min, max, room, at, dragging]);

  const valueAt = (x: number) => {
    'worklet';
    const settled = ((rest - min) / (max - min)) * room;
    return Math.abs(x - settled) < 6 ? rest : min + (x / room) * (max - min);
  };
  const go = (x: number) => {
    'worklet';
    at.set(Math.min(room, Math.max(0, x)));
    scheduleOnRN(onChange, valueAt(at.get()));
  };

  const pan = usePanGesture({
    // Up and down stays with the panel, which may scroll.
    activeOffsetX: [-4, 4],
    onBegin: () => {
      'worklet';
      dragging.set(true);
      origin.set(at.get());
    },
    onUpdate: (e) => {
      'worklet';
      go(origin.get() + e.translationX);
    },
    onDeactivate: () => {
      'worklet';
      scheduleOnRN(onDone, valueAt(at.get()));
    },
    onFinalize: () => {
      'worklet';
      dragging.set(false);
    },
  });
  const tap = useTapGesture({
    onActivate: (e) => {
      'worklet';
      go(e.x - KNOB / 2);
      scheduleOnRN(onDone, valueAt(at.get()));
    },
  });
  const either = useExclusiveGestures(pan, tap);

  const knob = useAnimatedStyle(() => ({ transform: [{ translateX: at.get() }] }));
  const fill = useAnimatedStyle(() => {
    const from = ((rest - min) / (max - min)) * room;
    return { left: Math.min(from, at.get()) + KNOB / 2, width: Math.abs(at.get() - from) };
  });

  const nudge = (by: number) => {
    const next = Math.min(max, Math.max(min, value + (by * (max - min)) / 20));
    onChange(next);
    onDone(next);
  };

  return (
    <View style={styles.row}>
      <Text variant="label" style={styles.label} numberOfLines={1}>
        {label}
      </Text>
      <GestureDetector gesture={either}>
        <View
          style={styles.touch}
          onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={label}
          accessibilityValue={{ text }}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={(e) => nudge(e.nativeEvent.actionName === 'increment' ? 1 : -1)}
        >
          <View style={styles.track} />
          <View style={[styles.notch, { left: ((rest - min) / (max - min)) * room + KNOB / 2 - 1 }]} />
          <Animated.View style={[styles.track, styles.fill, fill]} />
          <Animated.View style={[styles.knob, knob]} />
        </View>
      </GestureDetector>
      <Text variant="numeric" style={styles.value} numberOfLines={1}>
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: hitTarget },
  label: { width: 78 },
  value: { width: 48, textAlign: 'right' },
  touch: { flex: 1, height: hitTarget, justifyContent: 'center' },
  track: { position: 'absolute', left: KNOB / 2, right: KNOB / 2, height: 5, borderRadius: radius.pill, backgroundColor: color.hairlineStrong },
  fill: { right: undefined, backgroundColor: color.accent },
  notch: { position: 'absolute', width: 2, height: 13, backgroundColor: color.textSecondary },
  knob: { width: KNOB, height: KNOB, borderRadius: KNOB / 2, backgroundColor: color.cream },
});
