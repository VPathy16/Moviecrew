import { useQueryClient } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useVideoPlayer, VideoView, type VideoPlayer } from 'expo-video';
import { RotateCcw } from 'lucide-react-native';
import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { SequenceState } from '@/api/schema';
import { timelineKeys, useEdit } from '@/api/timeline';
import { Button } from '@/components/Button';
import { IconButton } from '@/components/IconButton';
import { SheetHeader } from '@/components/SheetHeader';
import { Text } from '@/components/Text';
import { TrimTrack } from '@/components/timeline/TrimTrack';
import { color, gutter, radius, space } from '@/design/tokens';
import { mediaUri } from '@/local/media';
import { activeTake, toFrames, toSeconds } from '@/lib/timeline';
import type { Range } from '@/lib/trim';

const FALLBACK_RATE = { num: 24, den: 1 };
/** The shortest clip a trim may leave, in seconds. */
const MIN_SECONDS = 0.5;

function seek(player: VideoPlayer, seconds: number) {
  player.currentTime = seconds;
}


/**
 * Trim a clip's in and out points over its whole source video. The frame
 * under the handle being dragged shows in the preview above. Saving sends one trim_clip, and the storyline ripples.
 */
export default function Trim() {
  const { id, clip: clipId } = useLocalSearchParams<{ id: string; clip: string }>();
  const insets = useSafeAreaInsets();
  const client = useQueryClient();
  const edit = useEdit(id);

  const state = client.getQueryData<SequenceState>(timelineKeys.sequence(id));
  const clip = state?.sequence.primary.find((c) => c.id === clipId);
  const rate = state?.sequence.rate ?? FALLBACK_RATE;
  const take = clip ? activeTake(clip) : undefined;
  const media = take ? state?.media[take.media_id] : undefined;
  // The source's length: the server's probe, else at least the trimmed range.
  const frames = Math.max(
    take?.source_out ?? 0,
    media?.frames ?? (media?.duration_s ? toFrames(media.duration_s, rate) : 0),
  );
  const minFrames = Math.min(frames, Math.max(1, toFrames(MIN_SECONDS, rate)));
  const original = useMemo<Range>(() => ({ start: take?.source_in ?? 0, end: take?.source_out ?? frames }), [take, frames]);

  const [range, setRange] = useState<Range>(original);
  const [focus, setFocus] = useState<'start' | 'end'>('start');
  const [error, setError] = useState<string | null>(null);

  const player = useVideoPlayer(take ? { uri: mediaUri(take.media_id) } : null, (p) => {
    p.muted = true;
    p.pause();
  });

  // Show the frame under the handle the person is moving.
  useEffect(() => {
    const at = focus === 'start' ? range.start : Math.max(range.start, range.end - 1);
    seek(player, toSeconds(at, rate));
  }, [player, range, focus, rate]);

  if (!clip || !take) {
    return (
      <View style={[styles.root, { paddingBottom: insets.bottom }]}>
        <SheetHeader title="Trim" />
        <Text variant="body" tone="secondary" style={styles.inset}>
          This clip is no longer on the timeline.
        </Text>
      </View>
    );
  }

  const changed = range.start !== original.start || range.end !== original.end;
  const seconds = (f: number) => toSeconds(f, rate).toFixed(1);

  const save = () => {
    setError(null);
    edit.mutate(
      { commands: [{ op: 'trim_clip', clip_id: clip.id, source_in: range.start, source_out: range.end }], label: 'Trim clip', base: state },
      {
        onSuccess: () => router.back(),
        onError: (e) => setError(e.message || 'Couldn’t save the trim.'),
      },
    );
  };

  const reset = () => {
    setRange({ start: 0, end: frames });
  };

  return (
    <View style={[styles.root, { paddingBottom: insets.bottom + space.lg }]}>
      <SheetHeader title="Trim" subtitle="Drag either edge. The clips after it close up." />

      <View style={styles.preview}>
        <VideoView player={player} style={StyleSheet.absoluteFill} contentFit="contain" nativeControls={false} />
        <View style={styles.badge}>
          <Text variant="label" caps>
            {focus === 'start' ? 'First frame' : 'Last frame'}
          </Text>
        </View>
      </View>

      <View style={styles.readout}>
        <Readout label="In" value={`${seconds(range.start)} s`} />
        <Readout label="Length" value={`${seconds(range.end - range.start)} s`} strong />
        <Readout label="Out" value={`${seconds(range.end)} s`} />
      </View>

      <TrimTrack
        mediaId={take.media_id}
        seconds={toSeconds(frames, rate)}
        frames={frames}
        minFrames={minFrames}
        range={range}
        onChange={(next, side) => {
          setFocus(side);
          setRange(next);
        }}
      />

      {error ? (
        <Text variant="caption" tone="danger" style={styles.inset} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}

      <View style={styles.footer}>
        <IconButton icon={RotateCcw} label="Use the whole clip" disabled={range.start === 0 && range.end === frames} onPress={reset} />
        <View style={{ flex: 1 }}>
          <Button title="Save trim" disabled={!changed} loading={edit.isPending} onPress={save} />
        </View>
      </View>
    </View>
  );
}

function Readout({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <View style={styles.readoutCell}>
      <Text variant="label" tone="tertiary" caps>
        {label}
      </Text>
      <Text variant="numeric" tone={strong ? 'accent' : undefined}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg },
  inset: { paddingHorizontal: gutter },
  preview: {
    marginHorizontal: gutter,
    aspectRatio: 16 / 9,
    borderRadius: radius.lg,
    overflow: 'hidden',
    backgroundColor: color.surface,
  },
  badge: {
    position: 'absolute',
    left: space.md,
    top: space.md,
    paddingHorizontal: space.sm,
    paddingVertical: space.xxs,
    borderRadius: radius.pill,
    backgroundColor: color.scrim,
  },
  readout: { flexDirection: 'row', paddingHorizontal: gutter, paddingTop: space.xl, paddingBottom: space.lg },
  readoutCell: { flex: 1, alignItems: 'center', gap: space.xxs },
  footer: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: gutter, marginTop: 'auto', paddingTop: space.xl },
});
