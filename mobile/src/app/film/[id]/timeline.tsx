import { router, useLocalSearchParams } from 'expo-router';
import {
  ArrowLeftToLine,
  ArrowRightToLine,
  ChevronLeft,
  ChevronsLeft,
  ChevronsRight,
  Pause,
  Layers,
  PersonStanding,
  Play,
  Scissors,
  ScrollText,
  Sparkles,
  Trash2,
  Undo2,
  Upload,
  UserRoundPen,
  X,
} from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useEdit, useFilm, useFilmItems, useSequence, useStory, useUndo } from '@/api/timeline';
import { Button } from '@/components/Button';
import { IconButton } from '@/components/IconButton';
import { Text } from '@/components/Text';
import { ClipStrip } from '@/components/timeline/ClipStrip';
import { Preview } from '@/components/timeline/Preview';
import { ToolButton } from '@/components/timeline/ToolButton';
import { color, gutter, radius, space } from '@/design/tokens';
import { dismissJob } from '@/local/jobs';
import { plannedShots } from '@/lib/story';
import { clipStarts, pendingJobs, timecode, toSeconds } from '@/lib/timeline';

const PX_PER_SECOND = 56;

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
  const [selected, setSelected] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);

  const seq = sequence.data?.sequence;
  const primary = useMemo(() => seq?.primary ?? [], [seq]);
  const jobs = useMemo(() => pendingJobs(items.data ?? [], dismissed), [items.data, dismissed]);
  const opening = plannedShots(story.data)[0];
  const failed = jobs.find((j) => j.state === 'failed');
  const { total } = clipStarts(primary);
  const selectedIndex = primary.findIndex((c) => c.id === selected);
  const takes = primary[selectedIndex]?.takes.length ?? 0;
  const rate = seq?.rate ?? { num: 24, den: 1 };

  const openGenerate = (mode: 'first' | 'before' | 'after', clip?: string) =>
    router.push({ pathname: '/film/[id]/generate', params: { id, mode, clip: clip ?? '' } });

  const openStory = () => {
    setPlaying(false);
    router.push({ pathname: '/film/[id]/story', params: { id } });
  };

  const openMotion = (clip?: string) => {
    setPlaying(false);
    router.push({ pathname: '/film/[id]/motion', params: { id, clip: clip ?? '' } });
  };

  const run = (commands: Parameters<typeof edit.mutate>[0]['commands'], label: string, after?: () => void) => {
    setNotice(null);
    edit.mutate(
      { commands, label, base: sequence.data },
      {
        onSuccess: after,
        onError: (e) => setNotice(e.message || 'Couldn’t save that change.'),
      },
    );
  };

  if (sequence.isLoading || !seq) {
    return (
      <View style={[styles.root, styles.center]}>
        {sequence.isError ? (
          <Text variant="body" tone="secondary">
            Can’t reach the studio.
          </Text>
        ) : (
          <ActivityIndicator color={color.accent} />
        )}
      </View>
    );
  }

  return (
    <View style={[styles.root, { paddingTop: insets.top + space.sm }]}>
      <View style={styles.header}>
        <IconButton icon={ChevronLeft} label="Back" onPress={() => router.back()} />
        <Text variant="headline" numberOfLines={1} style={styles.title}>
          {film.data?.title || 'Timeline'}
        </Text>
        <IconButton
          icon={Undo2}
          label="Undo"
          disabled={(sequence.data?.revision ?? 0) < 2 || undo.isPending}
          onPress={() => undo.mutate(undefined, { onError: () => setNotice('Nothing to undo.') })}
        />
        <IconButton icon={ScrollText} label="Story and shot list" onPress={openStory} />
        <IconButton
          icon={Upload}
          label="Export film"
          variant="accent"
          disabled={!primary.length}
          onPress={() => {
            setPlaying(false);
            router.push({ pathname: '/film/[id]/export', params: { id } });
          }}
        />
      </View>

      <View style={styles.stage}>
        <Preview
          sequence={seq}
          frame={frame}
          playing={playing}
          onFrame={setFrame}
          onEnded={() => setPlaying(false)}
        />
      </View>

      <View style={styles.transport}>
        <Text variant="numeric" style={styles.time}>
          {timecode(toSeconds(frame, rate))}
        </Text>
        <IconButton
          icon={playing ? Pause : Play}
          label={playing ? 'Pause' : 'Play'}
          size="lg"
          disabled={!primary.length}
          onPress={() => {
            if (!playing && frame >= total) setFrame(0);
            setPlaying((p) => !p);
          }}
        />
        <Text variant="numeric" tone="tertiary" style={[styles.time, styles.timeEnd]}>
          {timecode(toSeconds(total, rate))}
        </Text>
      </View>

      {primary.length || jobs.length ? (
        <ClipStrip
          rate={rate}
          primary={primary}
          jobs={jobs}
          pxPerFrame={(PX_PER_SECOND * rate.den) / rate.num}
          frame={frame}
          selected={selected}
          onScrub={(f) => {
            setPlaying(false);
            setFrame(f);
          }}
          onSelect={setSelected}
          onExtend={(mode) => openGenerate(mode, mode === 'before' ? primary[0]?.id : primary[primary.length - 1]?.id)}
          onJob={(job) => (job.state === 'failed' ? setNotice(job.item.error || job.item.place_error || 'This shot could not be made.') : null)}
        />
      ) : (
        <View style={styles.emptyCard}>
          <Text variant="label" tone="accent" caps>
            Opening shot
          </Text>
          <Text variant="body" tone="secondary" numberOfLines={4}>
            {opening?.shot.summary || film.data?.logline || 'Describe the first moment of your film.'}
          </Text>
          {opening || story.isPending ? null : <Button title="Write the story first" icon={ScrollText} onPress={openStory} />}
          <Button title="Generate opening shot" icon={Sparkles} variant={opening ? 'primary' : 'secondary'} onPress={() => openGenerate('first')} />
          <Button title="Copy a movement" icon={PersonStanding} variant="secondary" onPress={() => openMotion()} />
        </View>
      )}

      {failed || notice ? (
        <View style={styles.notice} accessibilityRole="alert">
          <Text variant="caption" tone="secondary" style={{ flex: 1 }} numberOfLines={3}>
            {notice ?? failed?.item.error ?? failed?.item.place_error ?? 'A shot could not be made.'}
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
      ) : null}

      <View style={[styles.tools, { paddingBottom: insets.bottom + space.md }]}>
        {primary.length ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.toolRow}>
            {selected && selectedIndex >= 0 ? (
              <>
                <ToolButton icon={ArrowLeftToLine} label="Before" tone="accent" onPress={() => openGenerate('before', selected)} />
                <ToolButton icon={ArrowRightToLine} label="After" tone="accent" onPress={() => openGenerate('after', selected)} />
                <ToolButton icon={PersonStanding} label="Movement" tone="accent" onPress={() => openMotion(selected)} />
                <ToolButton
                  icon={UserRoundPen}
                  label="Person"
                  tone="accent"
                  onPress={() => {
                    setPlaying(false);
                    router.push({ pathname: '/film/[id]/swap', params: { id, clip: selected } });
                  }}
                />
                {takes > 1 ? (
                  <ToolButton
                    icon={Layers}
                    label={`Take ${primary[selectedIndex]!.active + 1} of ${takes}`}
                    onPress={() => run([{ op: 'set_take', clip_id: selected, active: (primary[selectedIndex]!.active + 1) % takes }], 'Switch take')}
                  />
                ) : null}
                <ToolButton
                  icon={Scissors}
                  label="Trim"
                  onPress={() => router.push({ pathname: '/film/[id]/trim', params: { id, clip: selected } })}
                />
                <ToolButton
                  icon={ChevronsLeft}
                  label="Earlier"
                  disabled={selectedIndex === 0}
                  onPress={() => run([{ op: 'move_clip', clip_id: selected, index: selectedIndex - 1 }], 'Move clip earlier')}
                />
                <ToolButton
                  icon={ChevronsRight}
                  label="Later"
                  disabled={selectedIndex === primary.length - 1}
                  onPress={() => run([{ op: 'move_clip', clip_id: selected, index: selectedIndex + 1 }], 'Move clip later')}
                />
                <ToolButton
                  icon={Trash2}
                  label="Delete"
                  tone="danger"
                  onPress={() => run([{ op: 'remove_clip', clip_id: selected }], 'Delete clip', () => setSelected(null))}
                />
              </>
            ) : (
              <>
                <ToolButton icon={ArrowLeftToLine} label="Extend start" tone="accent" onPress={() => openGenerate('before', primary[0]!.id)} />
                <ToolButton
                  icon={ArrowRightToLine}
                  label="Extend end"
                  tone="accent"
                  onPress={() => openGenerate('after', primary[primary.length - 1]!.id)}
                />
                <ToolButton icon={PersonStanding} label="Movement" tone="accent" onPress={() => openMotion()} />
                <Text variant="caption" tone="tertiary" style={styles.hint}>
                  Tap a clip to edit it
                </Text>
              </>
            )}
          </ScrollView>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg },
  center: { alignItems: 'center', justifyContent: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: gutter },
  title: { flex: 1, textAlign: 'center' },
  stage: { flex: 1, paddingHorizontal: gutter, paddingVertical: space.lg, justifyContent: 'center' },
  transport: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.xl, paddingBottom: space.sm },
  time: { width: 72, textAlign: 'right' },
  timeEnd: { textAlign: 'left' },
  emptyCard: {
    marginHorizontal: gutter,
    padding: space.xl,
    gap: space.md,
    borderRadius: radius.lg,
    backgroundColor: color.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairline,
  },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginHorizontal: gutter,
    marginTop: space.sm,
    paddingLeft: space.lg,
    borderRadius: radius.md,
    backgroundColor: color.surfaceRaised,
  },
  tools: { paddingTop: space.md, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.hairline, marginTop: space.md },
  toolRow: { paddingHorizontal: gutter, gap: space.md, alignItems: 'center', minWidth: '100%' },
  hint: { marginLeft: space.sm },
});
