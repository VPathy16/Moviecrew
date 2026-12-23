import { Image } from 'expo-image';
import { AlertCircle, ArrowLeftToLine, ArrowRightToLine } from 'lucide-react-native';
import { useEffect, useMemo, useRef } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, useWindowDimensions, View, type ScrollViewInstance } from 'react-native';

import { mediaSource } from '@/api/client';
import type { Clip } from '@/api/schema';
import { color, radius, space } from '@/design/tokens';
import { activeTake, frameAtX, layoutStrip, xAtFrame, type Job } from '@/lib/timeline';

import { ScalePressable } from '../Pressable';
import { Text } from '../Text';

export const STRIP_HEIGHT = 64;
const JOB_WIDTH = 96;
const GAP = 2;
const ADD_SIZE = 48;

type Props = {
  film: string;
  primary: readonly Clip[];
  jobs: readonly Job[];
  pxPerFrame: number;
  frame: number;
  selected: string | null;
  onScrub: (frame: number) => void;
  onSelect: (clipId: string | null) => void;
  onExtend: (mode: 'before' | 'after') => void;
  onJob: (job: Job) => void;
};

const filmstrip = (film: string, media: string) =>
  `/api/projects/${encodeURIComponent(film)}/film-media/${encodeURIComponent(media)}/filmstrip`;

/**
 * The storyline as a strip of filmstrips under a fixed playhead. Dragging
 * the strip scrubs; while the film plays, the strip moves under the
 * playhead. Pending generations show where they will land.
 */
export function ClipStrip({ film, primary, jobs, pxPerFrame, frame, selected, onScrub, onSelect, onExtend, onJob }: Props) {
  const { width: screen } = useWindowDimensions();
  const scroll = useRef<ScrollViewInstance>(null);
  const dragging = useRef(false);
  const { segments, width, total } = useMemo(() => layoutStrip(primary, jobs, pxPerFrame, JOB_WIDTH, GAP), [primary, jobs, pxPerFrame]);
  const half = screen / 2;

  useEffect(() => {
    if (!dragging.current) scroll.current?.scrollTo({ x: xAtFrame(segments, frame), animated: false });
  }, [frame, segments]);

  return (
    <View style={styles.wrap}>
      <ScrollView
        ref={scroll}
        horizontal
        showsHorizontalScrollIndicator={false}
        scrollEventThrottle={16}
        decelerationRate="fast"
        contentContainerStyle={{ paddingHorizontal: half }}
        onScrollBeginDrag={() => {
          dragging.current = true;
        }}
        onScroll={(e) => {
          if (dragging.current) onScrub(frameAtX(segments, e.nativeEvent.contentOffset.x, total));
        }}
        onMomentumScrollEnd={() => {
          dragging.current = false;
        }}
        onScrollEndDrag={(e) => {
          if (!e.nativeEvent.velocity || Math.abs(e.nativeEvent.velocity.x) < 0.05) dragging.current = false;
        }}
        accessibilityLabel="Timeline. Drag to move through the film."
      >
        <Pressable style={{ width, height: STRIP_HEIGHT }} onPress={() => onSelect(null)} accessible={false}>
          {primary.length ? (
            <>
              <AddTile side="before" style={{ left: -ADD_SIZE - space.sm }} onPress={() => onExtend('before')} />
              <AddTile side="after" style={{ left: width + space.sm }} onPress={() => onExtend('after')} />
            </>
          ) : null}
          {segments.map((s) =>
            s.kind === 'clip' ? (
              <ScalePressable
                key={s.clip.id}
                haptic="selection"
                pressScale={0.98}
                onPress={() => onSelect(s.clip.id === selected ? null : s.clip.id)}
                accessibilityRole="button"
                accessibilityLabel={`Clip ${s.index + 1}`}
                accessibilityState={{ selected: s.clip.id === selected }}
                style={[styles.clip, { left: s.x, width: Math.max(4, s.width) }]}
              >
                <Image
                  source={mediaSource(filmstrip(film, activeTake(s.clip).media_id))}
                  style={StyleSheet.absoluteFill}
                  contentFit="cover"
                  contentPosition="left"
                  transition={150}
                  recyclingKey={s.clip.id}
                />
                {s.clip.id === selected ? <View style={styles.selected} pointerEvents="none" /> : null}
              </ScalePressable>
            ) : (
              <ScalePressable
                key={s.job.item.id}
                onPress={() => onJob(s.job)}
                accessibilityRole="button"
                accessibilityLabel={s.job.state === 'failed' ? 'Generation failed. Open for details.' : 'Generating a shot'}
                style={[styles.job, s.job.state === 'failed' && styles.jobFailed, { left: s.x, width: s.width }]}
              >
                {s.job.state === 'failed' ? (
                  <AlertCircle size={18} color={color.danger} />
                ) : (
                  <ActivityIndicator size="small" color={color.accent} />
                )}
                <Text variant="caption" tone={s.job.state === 'failed' ? 'secondary' : 'accent'}>
                  {s.job.state === 'failed' ? 'Failed' : 'Generating'}
                </Text>
              </ScalePressable>
            ),
          )}
        </Pressable>
      </ScrollView>
      <View pointerEvents="none" style={[styles.playhead, { left: half - 1 }]} />
    </View>
  );
}

function AddTile({ side, style, onPress }: { side: 'before' | 'after'; style: object; onPress: () => void }) {
  const Icon = side === 'before' ? ArrowLeftToLine : ArrowRightToLine;
  return (
    <ScalePressable
      onPress={onPress}
      haptic="medium"
      accessibilityRole="button"
      accessibilityLabel={side === 'before' ? 'Extend the start of the film' : 'Extend the end of the film'}
      style={[styles.add, style]}
    >
      <Icon size={20} color={color.accent} strokeWidth={2.2} />
    </ScalePressable>
  );
}

const styles = StyleSheet.create({
  wrap: { height: STRIP_HEIGHT + space.xl, justifyContent: 'center' },
  clip: { position: 'absolute', top: 0, height: STRIP_HEIGHT, borderRadius: radius.sm, overflow: 'hidden', backgroundColor: color.surfaceRaised },
  selected: { ...StyleSheet.absoluteFill, borderRadius: radius.sm, borderWidth: 2.5, borderColor: color.accent },
  job: {
    position: 'absolute',
    top: 0,
    height: STRIP_HEIGHT,
    borderRadius: radius.sm,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: color.accent,
    backgroundColor: color.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.xs,
  },
  jobFailed: { borderColor: color.danger, backgroundColor: 'rgba(255,90,95,0.10)' },
  add: {
    position: 'absolute',
    top: (STRIP_HEIGHT - ADD_SIZE) / 2,
    width: ADD_SIZE,
    height: ADD_SIZE,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: color.hairlineStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playhead: { position: 'absolute', top: 0, bottom: 0, width: 2, borderRadius: 1, backgroundColor: color.text },
});
