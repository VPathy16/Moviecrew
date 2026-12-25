import { AlertCircle, Plus } from 'lucide-react-native';
import { useEffect, useMemo, useRef } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, useWindowDimensions, View, type ScrollViewInstance } from 'react-native';

import type { Clip } from '@/api/schema';
import { color, radius, space, type Block } from '@/design/tokens';
import { activeTake, frameAtX, layoutStrip, toSeconds, xAtFrame, type Job, type Rate } from '@/lib/timeline';

import { Filmstrip } from './Filmstrip';

import { ScalePressable } from '../Pressable';
import { Text } from '../Text';

const FILM_HEIGHT = 72;
/** The coloured foot of a clip, which names it. */
const NAME_HEIGHT = 28;
const STRIP_HEIGHT = FILM_HEIGHT + NAME_HEIGHT;
const JOB_WIDTH = 104;
const GAP = 5;
const ADD_SIZE = 48;

type Props = {
  rate: Rate;
  primary: readonly Clip[];
  jobs: readonly Job[];
  pxPerFrame: number;
  frame: number;
  /** The clip the tools work on: the one under the playhead. */
  current: string | null;
  /** What a clip shows, and its scene's colour. */
  about: (clip: Clip, index: number) => { name: string; block: Block };
  onScrub: (frame: number) => void;
  onSelect: (clipId: string) => void;
  onExtend: (mode: 'before' | 'after') => void;
  onJob: (job: Job) => void;
};

/**
 * The storyline as a strip of filmstrips under a fixed playhead. Dragging
 * the strip scrubs; while the film plays, the strip moves under the
 * playhead. Pending generations show where they will land.
 */
export function ClipStrip({ rate, primary, jobs, pxPerFrame, frame, current, about, onScrub, onSelect, onExtend, onJob }: Props) {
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
        <View style={{ width, height: STRIP_HEIGHT }}>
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
                onPress={() => onSelect(s.clip.id)}
                accessibilityRole="button"
                accessibilityLabel={`Clip ${s.index + 1}, ${about(s.clip, s.index).name}`}
                accessibilityState={{ selected: s.clip.id === current }}
                style={[styles.clip, { left: s.x, width: Math.max(4, s.width), backgroundColor: about(s.clip, s.index).block.fill }]}
              >
                <Filmstrip
                  mediaId={activeTake(s.clip).media_id}
                  from={toSeconds(activeTake(s.clip).source_in, rate)}
                  to={toSeconds(activeTake(s.clip).source_out, rate)}
                  width={Math.max(4, s.width)}
                  height={FILM_HEIGHT}
                />
                <View style={styles.name}>
                  <Text variant="label" numberOfLines={1} maxFontSizeMultiplier={1.1} style={{ color: about(s.clip, s.index).block.ink }}>
                    {about(s.clip, s.index).name}
                  </Text>
                </View>
                {s.clip.id === current ? <View style={styles.selected} pointerEvents="none" /> : null}
              </ScalePressable>
            ) : (
              <ScalePressable
                key={s.job.item.id}
                onPress={() => onJob(s.job)}
                accessibilityRole="button"
                accessibilityLabel={s.job.state === 'failed' ? 'A shot failed. Opens the reason.' : JOB_WORDS[s.job.item.status] ?? 'Being made'}
                style={[styles.job, s.job.state === 'failed' && styles.jobFailed, { left: s.x, width: s.width }]}
              >
                {s.job.state === 'failed' ? (
                  <AlertCircle size={18} color={color.danger} />
                ) : (
                  <ActivityIndicator size="small" color={color.accent} />
                )}
                <Text variant="caption" tone={s.job.state === 'failed' ? 'secondary' : 'accent'}>
                  {s.job.state === 'failed' ? 'Failed' : (JOB_WORDS[s.job.item.status] ?? 'Filming')}
                </Text>
              </ScalePressable>
            ),
          )}
        </View>
      </ScrollView>
      <View pointerEvents="none" style={[styles.playhead, { left: half - 2.5 }]} />
    </View>
  );
}

/** Waiting its turn on the phone, or with OpenRouter. */
const JOB_WORDS: Record<string, string> = { queued: 'Waiting', submitting: 'Sending' };

function AddTile({ side, style, onPress }: { side: 'before' | 'after'; style: object; onPress: () => void }) {
  return (
    <ScalePressable
      onPress={onPress}
      haptic="medium"
      accessibilityRole="button"
      accessibilityLabel={side === 'before' ? 'Add a shot at the start' : 'Add a shot at the end'}
      style={[styles.add, style]}
    >
      <Plus size={24} color={color.textOnAccent} strokeWidth={2.8} />
    </ScalePressable>
  );
}

const styles = StyleSheet.create({
  name: { height: NAME_HEIGHT, justifyContent: 'center', paddingHorizontal: space.sm },
  wrap: { height: STRIP_HEIGHT + space.xl, justifyContent: 'center' },
  clip: { position: 'absolute', top: 0, height: STRIP_HEIGHT, borderRadius: 14, overflow: 'hidden' },
  selected: { ...StyleSheet.absoluteFill, borderRadius: 14, borderWidth: 4, borderColor: color.cream },
  job: {
    position: 'absolute',
    top: 0,
    height: STRIP_HEIGHT,
    borderRadius: 14,
    backgroundColor: color.ink,
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.xs,
  },
  jobFailed: { borderWidth: 2, borderColor: color.danger },
  add: {
    position: 'absolute',
    top: (STRIP_HEIGHT - ADD_SIZE) / 2,
    width: ADD_SIZE,
    height: ADD_SIZE,
    borderRadius: radius.md,
    backgroundColor: color.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playhead: { position: 'absolute', top: 0, bottom: 0, width: 5, borderRadius: 3, backgroundColor: color.cream, borderWidth: 1, borderColor: color.ink },
});
