import { useEffect, useState } from 'react';
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { color, gutter, radius } from '@/design/tokens';
import { dragHandle, toFrameRange, toPixelRange, type Range } from '@/lib/trim';

import { Filmstrip } from './Filmstrip';

const TRACK_HEIGHT = 56;
const HANDLE = 22;

type Side = 'start' | 'end';
type Props = {
  mediaId: string;
  /** The whole video's length, in seconds and in frames. */
  seconds: number;
  frames: number;
  minFrames: number;
  maxFrames?: number;
  range: Range;
  onChange: (range: Range, side: Side) => void;
};

/** A video's filmstrip with two handles. They move on the UI thread and tell React the frame range as they go. */
export function TrimTrack({ mediaId, seconds, frames, minFrames, maxFrames = frames, range, onChange }: Props) {
  const [width, setWidth] = useState(0);
  const track = useSharedValue(0);
  const px = useSharedValue<Range>({ start: 0, end: 0 });
  const origin = useSharedValue(0);
  const dragging = useSharedValue(false);

  // Follow changes made elsewhere, such as a reset, but never fight the finger.
  useEffect(() => {
    if (!dragging.get()) px.set(toPixelRange(range, width, frames));
  }, [range, width, frames, px, dragging]);

  const onLayout = (e: LayoutChangeEvent) => {
    track.set(e.nativeEvent.layout.width);
    setWidth(e.nativeEvent.layout.width);
  };

  const shared = { px, track, origin, dragging, frames, minFrames, maxFrames, onChange };
  const startPan = useHandle('start', shared);
  const endPan = useHandle('end', shared);

  const leftShade = useAnimatedStyle(() => ({ width: px.get().start }));
  const rightShade = useAnimatedStyle(() => ({ left: px.get().end, right: 0 }));
  const window = useAnimatedStyle(() => ({ left: px.get().start, width: px.get().end - px.get().start }));
  const startKnob = useAnimatedStyle(() => ({ transform: [{ translateX: px.get().start - HANDLE }] }));
  const endKnob = useAnimatedStyle(() => ({ transform: [{ translateX: px.get().end }] }));

  const at = (frame: number) => ((frame / Math.max(frames, 1)) * seconds).toFixed(1);

  return (
    <View style={styles.wrap}>
      <View style={styles.track} onLayout={onLayout} accessibilityLabel={`Kept ${at(range.start)} to ${at(range.end)} seconds`}>
        {width ? (
          <View style={styles.strip}>
            <Filmstrip mediaId={mediaId} from={0} to={seconds} width={width} height={TRACK_HEIGHT} />
          </View>
        ) : null}
        <Animated.View pointerEvents="none" style={[styles.shade, { left: 0 }, leftShade]} />
        <Animated.View pointerEvents="none" style={[styles.shade, rightShade]} />
        <Animated.View pointerEvents="none" style={[styles.window, window]} />
        <GestureDetector gesture={startPan}>
          <Animated.View style={[styles.knob, styles.knobStart, startKnob]} accessibilityRole="adjustable" accessibilityLabel="Start of clip">
            <View style={styles.grip} />
          </Animated.View>
        </GestureDetector>
        <GestureDetector gesture={endPan}>
          <Animated.View style={[styles.knob, styles.knobEnd, endKnob]} accessibilityRole="adjustable" accessibilityLabel="End of clip">
            <View style={styles.grip} />
          </Animated.View>
        </GestureDetector>
      </View>
    </View>
  );
}

type HandleState = {
  px: SharedValue<Range>;
  track: SharedValue<number>;
  origin: SharedValue<number>;
  dragging: SharedValue<boolean>;
  frames: number;
  minFrames: number;
  maxFrames: number;
  onChange: (range: Range, side: Side) => void;
};

function useHandle(side: Side, { px, track, origin, dragging, frames, minFrames, maxFrames, onChange }: HandleState) {
  return usePanGesture({
    hitSlop: { horizontal: 16, vertical: 12 },
    onBegin: () => {
      'worklet';
      dragging.set(true);
      origin.set(px.get()[side]);
    },
    onUpdate: (e) => {
      'worklet';
      const width = track.get();
      const pixels = (f: number) => (frames ? (f / frames) * width : width);
      const next = dragHandle(px.get(), side, origin.get() + e.translationX, width, pixels(minFrames), pixels(maxFrames));
      px.set(next);
      scheduleOnRN(onChange, toFrameRange(next, width, frames, minFrames), side);
    },
    onFinalize: () => {
      'worklet';
      dragging.set(false);
    },
  });
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: gutter + HANDLE },
  strip: { ...StyleSheet.absoluteFill, borderRadius: radius.sm, overflow: 'hidden' },
  track: { height: TRACK_HEIGHT, borderRadius: radius.sm, backgroundColor: color.surfaceRaised },
  shade: { position: 'absolute', top: 0, bottom: 0, backgroundColor: color.scrim },
  window: {
    position: 'absolute',
    top: -2,
    bottom: -2,
    borderTopWidth: 3,
    borderBottomWidth: 3,
    borderColor: color.accent,
  },
  knob: {
    position: 'absolute',
    top: -2,
    bottom: -2,
    width: HANDLE,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.accent,
  },
  knobStart: { left: 0, borderTopLeftRadius: radius.sm, borderBottomLeftRadius: radius.sm },
  knobEnd: { left: 0, borderTopRightRadius: radius.sm, borderBottomRightRadius: radius.sm },
  grip: { width: 3, height: 20, borderRadius: 2, backgroundColor: color.textOnAccent },
});
