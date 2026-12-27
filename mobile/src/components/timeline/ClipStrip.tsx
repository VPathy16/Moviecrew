import { AlertCircle, Blend, Music as Note, Plus, Type } from 'lucide-react-native';
import { useEffect, useMemo, useRef } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, useWindowDimensions, View, type ScrollViewInstance } from 'react-native';

import type { Clip } from '@/api/schema';
import { color, radius, space, type Block } from '@/design/tokens';
import { musicLength, titleRows, type Music, type Title } from '@/lib/layers';
import { activeTake, frameAtX, layoutStrip, toFrames, toSeconds, xAtFrame, type Job, type Rate } from '@/lib/timeline';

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
/** Titles and music, on lanes of their own under the clips. */
const LANE_HEIGHT = 30;
const LANE_GAP = 4;
const JOIN_SIZE = 26;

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
  titles: readonly Title[];
  music: Music | undefined;
  onTitle: (id: string) => void;
  onMusic: () => void;
  onTransition: (clipId: string) => void;
};

/**
 * The storyline as a strip of filmstrips under a fixed playhead. Dragging
 * the strip scrubs; while the film plays, the strip moves under the
 * playhead. Pending generations show where they will land.
 */
export function ClipStrip({ rate, primary, jobs, pxPerFrame, frame, current, about, onScrub, onSelect, onExtend, onJob, titles, music, onTitle, onMusic, onTransition }: Props) {
  const { width: screen } = useWindowDimensions();
  const scroll = useRef<ScrollViewInstance>(null);
  const dragging = useRef(false);
  const { segments, width, total } = useMemo(() => layoutStrip(primary, jobs, pxPerFrame, JOB_WIDTH, GAP), [primary, jobs, pxPerFrame]);
  const half = screen / 2;
  const rows = useMemo(() => titleRows(titles, total), [titles, total]);
  const lanes = rows.length + (music ? 1 : 0);
  const laneTop = (lane: number) => STRIP_HEIGHT + LANE_GAP + lane * (LANE_HEIGHT + LANE_GAP);
  /** Where a stretch of the film lies on the strip. */
  const over = (start: number, end: number) => {
    const left = xAtFrame(segments, start);
    return { left, width: Math.max(LANE_HEIGHT, xAtFrame(segments, Math.min(end, total)) - left) };
  };

  useEffect(() => {
    if (!dragging.current) scroll.current?.scrollTo({ x: xAtFrame(segments, frame), animated: false });
  }, [frame, segments]);

  return (
    <View style={[styles.wrap, { height: laneTop(lanes) + space.xl }]}>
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
        <View style={{ width, height: laneTop(lanes) }}>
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
          {segments.map((s) =>
            s.kind === 'clip' && s.clip.transition ? (
              <ScalePressable
                key={`into-${s.clip.id}`}
                onPress={() => onTransition(s.clip.id)}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={`Transition into clip ${s.index + 1}`}
                style={[styles.join, { left: s.x - (s.index ? GAP / 2 : 0) - JOIN_SIZE / 2 }]}
              >
                <Blend size={15} color={color.textOnAccent} strokeWidth={2.6} />
              </ScalePressable>
            ) : null,
          )}
          {rows.flatMap((row, lane) =>
            row.map((t) => (
              <ScalePressable
                key={t.id}
                onPress={() => onTitle(t.id)}
                pressScale={0.98}
                haptic="selection"
                accessibilityRole="button"
                accessibilityLabel={`Title: ${t.text}`}
                style={[styles.lane, styles.words, { top: laneTop(lane) }, over(t.start, t.start + t.frames)]}
              >
                <Type size={14} color={color.ink} strokeWidth={2.6} />
                <Text variant="label" numberOfLines={1} maxFontSizeMultiplier={1.1} style={styles.wordsText}>
                  {t.text.replace(/\s+/g, ' ')}
                </Text>
              </ScalePressable>
            )),
          )}
          {music && total ? (
            <ScalePressable
              onPress={onMusic}
              pressScale={0.98}
              haptic="selection"
              accessibilityRole="button"
              accessibilityLabel={`Music: ${music.name}`}
              style={[styles.lane, styles.song, { top: laneTop(rows.length) }, over(0, toFrames(musicLength(music, toSeconds(total, rate)), rate))]}
            >
              <Note size={14} color={color.cream} strokeWidth={2.6} />
              <Text variant="label" numberOfLines={1} maxFontSizeMultiplier={1.1} style={styles.songText}>
                {music.name}
              </Text>
            </ScalePressable>
          ) : null}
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
  wrap: { justifyContent: 'center' },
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
  join: {
    position: 'absolute',
    top: (FILM_HEIGHT - JOIN_SIZE) / 2,
    width: JOIN_SIZE,
    height: JOIN_SIZE,
    borderRadius: 8,
    backgroundColor: color.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  lane: { position: 'absolute', height: LANE_HEIGHT, flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingHorizontal: space.sm, borderRadius: radius.sm, overflow: 'hidden' },
  words: { backgroundColor: color.cream },
  wordsText: { flexShrink: 1, color: color.ink },
  song: { backgroundColor: color.violet },
  songText: { flexShrink: 1, color: color.cream },
  playhead: { position: 'absolute', top: 0, bottom: 0, width: 5, borderRadius: 3, backgroundColor: color.cream, borderWidth: 1, borderColor: color.ink },
});
