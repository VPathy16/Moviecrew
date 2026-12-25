import { router, useLocalSearchParams } from 'expo-router';
import {
  ChevronLeft,
  ChevronsLeft,
  ChevronsRight,
  Images,
  Layers,
  ListEnd,
  ListStart,
  Maximize,
  Pause,
  PersonStanding,
  Play,
  RotateCcw,
  Scissors,
  Share,
  Sparkles,
  Trash2,
  Undo2,
  UserRoundPen,
  X,
} from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { Clip } from '@/api/schema';
import { useEdit, useFilm, useFilmItems, useSequence, useStory, useUndo } from '@/api/timeline';
import { Button } from '@/components/Button';
import { IconButton } from '@/components/IconButton';
import { Text } from '@/components/Text';
import { ClipStrip } from '@/components/timeline/ClipStrip';
import { Preview } from '@/components/timeline/Preview';
import { ToolButton } from '@/components/timeline/ToolButton';
import { color, gutter, radius, space } from '@/design/tokens';
import { dismissJob, dropQueue } from '@/local/jobs';
import { blockAt } from '@/lib/looks';
import { plannedShots } from '@/lib/story';
import { clipStarts, locate, pendingJobs, timecode, toSeconds } from '@/lib/timeline';

const PX_PER_SECOND = 40;

/** The film as clips under a fixed playhead. The tools work on whichever clip the playhead is on. */
export default function Timeline() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const sequence = useSequence(id);
  const items = useFilmItems(id);
  const film = useFilm(id);
  const story = useStory(id);
  const edit = useEdit(id);
  const undo = useUndo(id);

  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);

  const seq = sequence.data?.sequence;
  const primary = useMemo(() => seq?.primary ?? [], [seq]);
  const jobs = useMemo(() => pendingJobs(items.data ?? [], dismissed), [items.data, dismissed]);
  const planned = useMemo(() => new Map(plannedShots(story.data).map((p) => [p.shot.id, p])), [story.data]);
  const failed = jobs.find((j) => j.state === 'failed');
  const waiting = jobs.filter((j) => j.item.status === 'queued').length;
  const { starts, total } = clipStarts(primary);
  const rate = seq?.rate ?? { num: 24, den: 1 };
  // Past the last frame, the tools stay on the last clip.
  const index = locate(primary, Math.min(frame, Math.max(0, total - 1)))?.index ?? -1;
  const clip = primary[index];
  const takes = clip?.takes.length ?? 0;
  const line = planned.get(clip?.story_shot ?? '')?.shot.line;

  const go = (to: 'generate' | 'motion' | 'swap' | 'trim' | 'export' | 'story', params: Record<string, string> = {}) => {
    setPlaying(false);
    router.push({ pathname: `/film/[id]/${to}`, params: { id, ...params } });
  };

  /** A clip by what happens in it, in its scene's colour. */
  const about = ({ story_shot }: Clip, at: number) => {
    const p = planned.get(story_shot);
    return { name: p?.shot.summary ?? `Shot ${at + 1}`, block: p ? blockAt(p.sceneNumber) : blockAt(at % 2 ? 2 : 3) };
  };

  const run = (commands: Parameters<typeof edit.mutate>[0]['commands'], label: string, after?: () => void) => {
    setNotice(null);
    setPlaying(false);
    edit.mutate({ commands, label, base: sequence.data }, { onSuccess: after, onError: (e) => setNotice(e.message || 'Couldn’t save that change.') });
  };

  /** Moves the clip one place and keeps the playhead on it. */
  const move = (by: -1 | 1) => {
    const beside = primary[index + by];
    if (!clip || !beside) return;
    const length = (starts[index + by + 1] ?? total) - starts[index + by]!;
    run([{ op: 'move_clip', clip_id: clip.id, index: index + by }], by < 0 ? 'Move clip earlier' : 'Move clip later', () => setFrame(starts[index]! + by * length));
  };

  if (sequence.isLoading || !seq) {
    return (
      <View style={[styles.root, styles.center]}>
        {sequence.isError ? <Text variant="body">This film couldn’t be opened.</Text> : <ActivityIndicator color={color.accent} />}
      </View>
    );
  }

  const [w = 16, h = 9] = seq.canvas.aspect_ratio.split(':').map(Number);
  const trouble = notice ?? (failed ? failed.item.error || failed.item.place_error || 'A shot could not be made.' : null);

  return (
    <View style={[styles.root, { paddingTop: insets.top + space.sm }]}>
      <View style={styles.header}>
        <IconButton icon={ChevronLeft} label="Back" variant="ink" onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} />
        <Text variant="cardTitle" numberOfLines={1} style={styles.title}>
          {film.data?.title || 'Timeline'}
        </Text>
        <IconButton icon={Images} label="The film as pictures" variant="ink" onPress={() => go('story')} />
        <IconButton icon={Share} label="Save or share the film" variant="accent" disabled={!primary.length} onPress={() => go('export')} />
      </View>

      <View style={styles.stage}>
        <View style={w > h ? { aspectRatio: w / h } : styles.grow}>
          <Preview sequence={seq} frame={frame} playing={playing} onFrame={setFrame} onEnded={() => setPlaying(false)} />
        </View>
        {line ? (
          <View style={styles.line}>
            <Text variant="headline" numberOfLines={2} style={styles.centerText}>
              “{line}”
            </Text>
          </View>
        ) : null}
      </View>

      {primary.length ? (
        <View style={styles.transport}>
          <View style={styles.side}>
            <Text variant="title" numberOfLines={1} maxFontSizeMultiplier={1} style={styles.clock}>
              {timecode(toSeconds(frame, rate))}
            </Text>
            <Text variant="caption" style={styles.total}>
              of {timecode(toSeconds(total, rate))}
            </Text>
          </View>
          <IconButton
            icon={playing ? Pause : Play}
            label={playing ? 'Pause' : 'Play'}
            size="lg"
            solid
            variant="accent"
            onPress={() => {
              if (!playing && frame >= total) setFrame(0);
              setPlaying(!playing);
            }}
          />
          <View style={[styles.side, styles.sideEnd]}>
            <IconButton icon={Undo2} label="Undo" variant="ink" disabled={(sequence.data?.revision ?? 0) < 2 || undo.isPending} onPress={() => undo.mutate(undefined, { onError: () => setNotice('Nothing to undo.') })} />
            <IconButton
              icon={Maximize}
              label="Full screen"
              variant="ink"
              onPress={() => {
                setPlaying(false);
                router.push({ pathname: '/play', params: { id, from: frame < total ? frame : 0 } });
              }}
            />
          </View>
        </View>
      ) : null}

      {primary.length || jobs.length ? (
        <ClipStrip
          rate={rate}
          primary={primary}
          jobs={jobs}
          pxPerFrame={(PX_PER_SECOND * rate.den) / rate.num}
          frame={frame}
          current={clip?.id ?? null}
          about={about}
          onScrub={(f) => {
            setPlaying(false);
            setFrame(f);
          }}
          onSelect={(chosen) => {
            setPlaying(false);
            setFrame(starts[primary.findIndex((c) => c.id === chosen)] ?? 0);
          }}
          onExtend={(mode) => go('generate', { mode, clip: (mode === 'before' ? primary[0] : primary.at(-1))?.id ?? '' })}
          onJob={(job) => (job.state === 'failed' ? setNotice(job.item.error || job.item.place_error || 'This shot could not be made.') : null)}
        />
      ) : (
        <View style={styles.start}>
          <Text variant="title">Nothing filmed yet</Text>
          <Text variant="body">See the film as pictures first, then turn the ones you like into video.</Text>
          <Button title="Open the pictures" icon={Images} onPress={() => go('story')} />
          <Button title="Describe a shot" icon={Sparkles} variant="secondary" onPress={() => go('generate', { mode: 'first' })} />
          <Button title="Copy a movement" icon={PersonStanding} variant="secondary" onPress={() => go('motion')} />
        </View>
      )}

      {trouble ? (
        <View style={styles.notice} accessibilityRole="alert">
          <Text variant="caption" style={styles.grow} numberOfLines={3}>
            {trouble}
          </Text>
          <IconButton
            icon={X}
            variant="plain"
            label="Dismiss"
            onPress={() => {
              if (!notice && failed) {
                setDismissed(new Set([...dismissed, failed.item.id]));
                void dismissJob(id, failed.item.id);
              }
              setNotice(null);
            }}
          />
        </View>
      ) : jobs.length ? (
        <View style={styles.notice}>
          <Text variant="caption" style={styles.grow}>
            {waiting ? `${waiting} ${waiting === 1 ? 'shot waits' : 'shots wait'} for a turn. Keep MovieCrew open.` : 'Shots land here when they are done, or when you next open the app.'}
          </Text>
          {waiting ? <IconButton icon={X} variant="plain" label="Don’t make the waiting shots" onPress={() => void dropQueue(id)} /> : null}
        </View>
      ) : null}

      <View style={[styles.tools, { paddingBottom: insets.bottom + space.md }]}>
        {clip ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.toolRow}>
            <ToolButton icon={RotateCcw} label="Try again" tone="accent" onPress={() => go('generate', { mode: 'again', clip: clip.id })} />
            <ToolButton icon={ListEnd} label="Next shot" onPress={() => go('generate', { mode: 'after', clip: clip.id })} />
            <ToolButton icon={Scissors} label="Trim" onPress={() => go('trim', { clip: clip.id })} />
            {takes > 1 ? (
              <ToolButton icon={Layers} label={`Take ${clip.active + 1} of ${takes}`} onPress={() => run([{ op: 'set_take', clip_id: clip.id, active: (clip.active + 1) % takes }], 'Switch take', () => setFrame(starts[index]!))} />
            ) : null}
            <ToolButton icon={ListStart} label="Shot before" onPress={() => go('generate', { mode: 'before', clip: clip.id })} />
            <ToolButton icon={PersonStanding} label="Movement" onPress={() => go('motion', { clip: clip.id })} />
            <ToolButton icon={UserRoundPen} label="Person" onPress={() => go('swap', { clip: clip.id })} />
            <ToolButton icon={ChevronsLeft} label="Earlier" disabled={index === 0} onPress={() => move(-1)} />
            <ToolButton icon={ChevronsRight} label="Later" disabled={index === primary.length - 1} onPress={() => move(1)} />
            <ToolButton icon={Trash2} label="Delete" tone="danger" onPress={() => run([{ op: 'remove_clip', clip_id: clip.id }], 'Delete clip', () => setFrame(starts[index]!))} />
          </ScrollView>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.teal },
  center: { alignItems: 'center', justifyContent: 'center' },
  centerText: { textAlign: 'center' },
  grow: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: gutter, paddingBottom: space.md },
  title: { flex: 1, paddingHorizontal: space.xs },
  stage: { flex: 1, justifyContent: 'center' },
  line: { paddingHorizontal: gutter, paddingVertical: space.md, backgroundColor: color.vermilion },
  transport: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: gutter, paddingVertical: space.md },
  side: { flex: 1, flexDirection: 'row', alignItems: 'baseline', gap: space.xs },
  sideEnd: { justifyContent: 'flex-end', alignItems: 'center', gap: space.sm },
  clock: { fontVariant: ['tabular-nums'] },
  total: { color: color.text },
  start: { paddingHorizontal: gutter, paddingTop: space.lg, gap: space.md },
  notice: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 46, marginHorizontal: gutter, marginTop: space.sm, paddingLeft: space.lg, borderRadius: radius.md, backgroundColor: color.ink },
  tools: { paddingTop: space.md },
  toolRow: { paddingHorizontal: gutter, gap: space.sm, minWidth: '100%' },
});
