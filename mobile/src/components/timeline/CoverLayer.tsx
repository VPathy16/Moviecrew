import { useQuery } from '@tanstack/react-query';
import { Image } from 'expo-image';
import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';

import type { Clip, Sequence } from '@/api/schema';
import { colourFilters, colourOf, framingOf, placedStyle } from '@/lib/edits';
import { poseAt, type Cover, type Key } from '@/lib/layers';
import { heldAt } from '@/lib/timeline';
import { heldFrame } from '@/local/media';
import { useShape } from '@/local/useShape';

type Size = { width: number; height: number };
type Props = { cover: Cover; sequence: Sequence; stage: Size; /** The film's frame, moving evenly while it plays. */ clock: SharedValue<number> };

/** What carries one clip into the next: a flat colour, or the clip before held on its last frame. */
export function CoverLayer({ cover, sequence, stage, clock }: Props) {
  const from = cover.kind === 'still' ? sequence.primary[cover.from] : undefined;
  return (
    <Moving keys={cover.keys} stage={stage} clock={clock}>
      {cover.kind === 'colour' ? <View style={[styles.fill, { backgroundColor: cover.colour }]} /> : from ? <Held clip={from} sequence={sequence} stage={stage} /> : null}
    </Moving>
  );
}

function Moving({ keys, stage: { width, height }, clock, children }: { keys: readonly Key[]; stage: Size; clock: SharedValue<number>; children: ReactNode }) {
  const window = useAnimatedStyle(() => {
    const pose = poseAt(keys, clock.get());
    return pose ? { opacity: pose.opacity, left: pose.cut * width, width: (1 - pose.cut) * width } : { opacity: 0, left: 0, width };
  });
  const inside = useAnimatedStyle(() => {
    const pose = poseAt(keys, clock.get());
    return pose ? { left: -pose.cut * width, transform: [{ translateX: pose.x * width }, { scale: pose.scale }] } : { left: 0, transform: [{ translateX: 0 }, { scale: 1 }] };
  });
  return (
    <Animated.View pointerEvents="none" style={[styles.window, { height }, window]}>
      <Animated.View style={[styles.inside, { width, height }, inside]}>{children}</Animated.View>
    </Animated.View>
  );
}

function Held({ clip, sequence, stage }: { clip: Clip; sequence: Sequence; stage: Size }) {
  const { mediaId, seconds } = heldAt(clip, sequence.rate);
  const shape = useShape(mediaId);
  const { data: uri } = useQuery({ queryKey: ['held', mediaId, seconds], queryFn: () => heldFrame(mediaId, seconds), staleTime: Infinity });
  // Until it is ready there is a plain cut.
  if (!shape || !uri) return null;
  return (
    <View style={[styles.fill, styles.ground]}>
      <View style={[styles.fill, { filter: colourFilters(colourOf(clip)) }]}>
        <Image source={uri} contentFit="fill" style={[styles.inside, placedStyle(shape, stage, framingOf(clip), sequence.canvas.fit)]} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  window: { position: 'absolute', top: 0, overflow: 'hidden' },
  inside: { position: 'absolute' },
  fill: { ...StyleSheet.absoluteFill },
  ground: { backgroundColor: '#000', overflow: 'hidden' },
});
