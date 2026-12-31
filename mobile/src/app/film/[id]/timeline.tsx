import * as Crypto from 'expo-crypto';
import { router, useLocalSearchParams } from 'expo-router';
import {
  Blend,
  ChevronLeft,
  ChevronsLeft,
  ChevronsRight,
  CopyPlus,
  Crop,
  Film,
  Gauge,
  Images,
  Layers,
  ListEnd,
  ListStart,
  Maximize,
  Music as Note,
  Palette,
  Pause,
  PersonStanding,
  Play,
  Redo2,
  RotateCcw,
  Ratio,
  Scissors,
  Share,
  Sparkles,
  SquareSplitHorizontal,
  Trash2,
  Type,
  Undo2,
  UserRoundPen,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, TextInput, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { Clip } from '@/api/schema';
import { useEdit, useFilm, useFilmItems, useSequence, useStep, useStory } from '@/api/timeline';
import { Button } from '@/components/Button';
import { IconButton } from '@/components/IconButton';
import { ScalePressable } from '@/components/Pressable';
import { lettering, Text } from '@/components/Text';
import { MusicPanel, TitlePanel, TransitionPanel } from '@/components/timeline/AddPanels';
import { ClipStrip } from '@/components/timeline/ClipStrip';
import { EditPanel, type Panel } from '@/components/timeline/EditPanel';
import { Preview } from '@/components/timeline/Preview';
import { ToolButton } from '@/components/timeline/ToolButton';
import { color, gutter, radius, space, type } from '@/design/tokens';
import { updateFilm } from '@/local/films';
import { dismissJob, dropQueue } from '@/local/jobs';
import { bringVideo } from '@/local/ownVideo';
import { bringSong } from '@/local/song';
import { speedOf } from '@/lib/edits';
import { clearFrame, newTitle, TITLE_SECONDS, type Title as FilmTitle } from '@/lib/layers';
import { blockAt } from '@/lib/looks';
import { apply, EditError, type ClipEdit, type Command } from '@/lib/sequence';
import { plannedShots } from '@/lib/story';
import { clipStarts, locate, pendingJobs, timecode, toFrames, toSeconds } from '@/lib/timeline';

const PX_PER_SECOND = 40;
/** Below this height, in points, an open tool and the clip strip leave no room for the picture. */
const SHORT_SCREEN = 720;

/** An edit shown before it is kept, on the revision it was tried on. */
type Draft = { revision: number; command: Command };

/** What the open tools are for: the clip under the playhead, the film, or one title or transition. A title brings the words it starts from, which a new one doesn't have on the timeline yet. */
type Open = Panel | 'music' | { title: FilmTitle } | { into: string };

/** The film as clips under a fixed playhead. The tools work on whichever clip the playhead is on. */
export default function Timeline() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const sequence = useSequence(id);
  const items = useFilmItems(id);
  const film = useFilm(id);
  const story = useStory(id);
  const edit = useEdit(id);
  const step = useStep(id);

  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [bringing, setBringing] = useState(false);
  const [tools, setTools] = useState<'edit' | 'add' | 'make'>('edit');
  const [panel, setPanel] = useState<Open | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  /** Plays up to a frame, then goes back to another: a look at a transition. */
  const [glance, setGlance] = useState<{ until: number; back: number } | null>(null);
  /** A film started straight on the timeline has no idea, so no story and no pictures. */
  const scripted = Boolean(film.data?.logline);

  const seq = sequence.data?.sequence;
  const revision = sequence.data?.revision ?? 0;
  // Dropped by itself once the timeline it was tried on has changed, which is when the kept edit arrives.
  const shown = useMemo(() => {
    if (!seq || draft?.revision !== revision) return seq;
    try {
      return apply(seq, draft.command);
    } catch (e) {
      // A title with no words yet, or a clip that has gone.
      if (e instanceof EditError) return seq;
      throw e;
    }
  }, [seq, draft, revision]);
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

  /** Keeps a change. It says what something becomes, so it holds even if a new shot has just landed. */
  const settleOn = (command: Command, label: string, after?: () => void) => {
    setNotice(null);
    setDraft({ revision, command });
    edit.mutate(
      { commands: [command], label, base: undefined },
      {
        onSuccess: after,
        onError: (e) => {
          setDraft(null);
          setNotice(e.message || 'Couldn’t save that change.');
        },
      },
    );
  };

  const keep = (clip_id: string, patch: ClipEdit, label: string) => {
    const at = primary.findIndex((c) => c.id === clip_id);
    settleOn({ op: 'edit_clip', clip_id, patch }, label, () => {
      // A new speed changes how long the clip is, so the playhead goes back to its start.
      if ('speed' in patch) {
        setPlaying(false);
        setFrame(starts[at] ?? 0);
      }
      // Seen from a little before it.
      if (patch.transition) {
        const cut = starts[at] ?? 0;
        setFrame(Math.max(0, cut - toFrames(1, rate)));
        const over = cut + toFrames(patch.transition.seconds, rate);
        setGlance({ until: over + toFrames(0.7, rate), back: over });
        setPlaying(true);
      }
    });
  };

  /** A copy of the clip, straight after it. */
  const duplicate = () => {
    if (!clip) return;
    const copy = { ...clip, id: Crypto.randomUUID(), transition: undefined };
    run([{ op: 'insert_clip', clip: copy, index: index + 1 }], 'Duplicate clip', () => setFrame(starts[index + 1] ?? total));
  };

  const open = (which: Open) => {
    setDraft(null);
    setPlaying(false);
    setPanel(which);
  };
  const close = () => {
    setDraft(null);
    setPanel(null);
  };

  /** Opens a title's tools with the playhead on it. */
  const openTitle = (title: FilmTitle) => {
    if (frame < title.start || frame >= title.start + title.frames) setFrame(Math.min(title.start, Math.max(0, total - 1)));
    open({ title });
  };
  const addTitle = () => {
    const start = Math.min(frame, Math.max(0, total - toFrames(TITLE_SECONDS.min, rate)));
    open({ title: newTitle(Crypto.randomUUID(), start, toFrames(TITLE_SECONDS.usual, rate)) });
  };

  const chooseSong = async () => {
    setNotice(null);
    setPlaying(false);
    setBringing(true);
    try {
      if (await bringSong(id)) open('music');
    } catch (e) {
      setNotice(e instanceof Error && e.message ? e.message : 'That song couldn’t be opened. Try another one.');
    } finally {
      setBringing(false);
    }
  };

  const goBack = (way: 'undo' | 'redo') => {
    // The open tools may be for something that this takes away.
    if (typeof panel === 'object' || panel === 'music') close();
    step.mutate(way);
  };

  /** Adds a video from the gallery after the current clip, then goes on to replace someone in it if that's what it is for. */
  const bring = async (then?: 'swap') => {
    setNotice(null);
    setPlaying(false);
    setBringing(true);
    try {
      const added = await bringVideo(id, 'gallery', clip?.id);
      if (!added) return;
      if (clip) setFrame(starts[index + 1] ?? total);
      if (then) go(then, { clip: added });
    } catch (e) {
      setNotice(e instanceof Error && e.message ? e.message : 'That video couldn’t be opened. Try another one.');
    } finally {
      setBringing(false);
    }
  };

  /** Cuts the clip in two where the playhead is. */
  const split = () => {
    const here = locate(primary, frame);
    if (here) run([{ op: 'split_clip', clip_id: here.clip.id, at: here.mediaFrame, new_id: Crypto.randomUUID() }], 'Split clip');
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
  // An open tool needs the picture above it, so what isn't about the tool waits, and on a short screen so do the clips.
  const working = Boolean(clip && panel);
  const editing = panel && typeof panel === 'object' && 'title' in panel ? panel.title : null;
  // As it is on the preview, with what is being tried.
  const title = editing && (shown?.titles?.find((t) => t.id === editing.id) ?? editing);
  const music = shown?.music;
  // The one the tools were opened on, wherever the playhead has gone since.
  const into = panel && typeof panel === 'object' && 'into' in panel ? shown?.primary.findIndex((c) => c.id === panel.into) : undefined;
  const joined = into === undefined ? undefined : shown?.primary[into];
  const cramped = working && height < SHORT_SCREEN;
  const trouble = notice ?? (failed && !working ? failed.item.error || failed.item.place_error || 'A shot could not be made.' : null);

  return (
    <View style={[styles.root, { paddingTop: insets.top + space.sm }]}>
      <View style={styles.header}>
        <IconButton icon={ChevronLeft} label="Back" variant="ink" onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} />
        {film.data ? <Title key={film.data.title} film={id} title={film.data.title} /> : <View style={styles.grow} />}
        {scripted ? <IconButton icon={Images} label="The film as pictures" variant="ink" onPress={() => go('story')} /> : null}
        {primary.length ? (
          <IconButton
            icon={Maximize}
            label="Full screen"
            variant="ink"
            onPress={() => {
              setPlaying(false);
              router.push({ pathname: '/play', params: { id, from: frame < total ? frame : 0 } });
            }}
          />
        ) : null}
        <IconButton icon={Share} label="Save or share the film" variant="accent" disabled={!primary.length} onPress={() => go('export')} />
      </View>

      {primary.length || jobs.length ? <View style={styles.stage}>
        <View style={w > h ? { height: (width * h) / w, flexShrink: 1 } : styles.grow}>
          <Preview
            sequence={shown ?? seq}
            frame={frame}
            playing={playing}
            onFrame={(f) => {
              const done = glance && playing && f >= glance.until;
              if (done) {
                setPlaying(false);
                setGlance(null);
              }
              setFrame(done ? glance.back : f);
            }}
            onEnded={() => {
              setPlaying(false);
              setGlance(null);
            }}
            adjusting={panel === 'size'}
            onFraming={(clip_id, framing) => {
              open('size');
              keep(clip_id, { framing }, 'Adjust picture');
            }}
            editing={editing?.id}
            onTitle={(t) => settleOn({ op: 'put_title', title: t }, 'Move title')}
            onOpenTitle={(which) => {
              const found = seq.titles?.find((t) => t.id === which);
              if (found) openTitle(found);
            }}
          />
        </View>
        {line && !cramped ? (
          <View style={styles.line}>
            <Text variant="headline" numberOfLines={2} style={styles.centerText}>
              “{line}”
            </Text>
          </View>
        ) : null}
      </View> : null}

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
              setGlance(null);
              setPlaying(!playing);
            }}
          />
          <View style={[styles.side, styles.sideEnd]}>
            <IconButton icon={Undo2} label="Undo" variant="ink" disabled={!sequence.data?.can_undo || step.isPending} onPress={() => goBack('undo')} />
            <IconButton icon={Redo2} label="Redo" variant="ink" disabled={!sequence.data?.can_redo || step.isPending} onPress={() => goBack('redo')} />
          </View>
        </View>
      ) : null}

      {cramped ? null : primary.length || jobs.length ? (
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
            setFrame(clearFrame(primary, primary.findIndex((c) => c.id === chosen)));
          }}
          onExtend={(mode) => go('generate', { mode, clip: (mode === 'before' ? primary[0] : primary.at(-1))?.id ?? '' })}
          onJob={(job) => (job.state === 'failed' ? setNotice(job.item.error || job.item.place_error || 'This shot could not be made.') : null)}
          titles={shown?.titles ?? []}
          music={music}
          onTitle={(which) => {
            const found = seq.titles?.find((t) => t.id === which);
            if (found) openTitle(found);
          }}
          onMusic={() => open('music')}
          onTransition={(clip_id) => {
            setFrame(clearFrame(primary, primary.findIndex((c) => c.id === clip_id)));
            open({ into: clip_id });
          }}
        />
      ) : (
        <View style={styles.start}>
          <Text variant="title">Nothing filmed yet</Text>
          <Text variant="body">{scripted ? 'See the film as pictures first, then turn the ones you like into video.' : 'Start with a video you have, or make a shot.'}</Text>
          {scripted ? <Button title="Open the pictures" icon={Images} onPress={() => go('story')} /> : null}
          <Button title="Add your video" icon={Film} variant={scripted ? 'secondary' : 'primary'} loading={bringing} onPress={() => void bring()} />
          {scripted ? null : <Button title="Replace someone in a video" icon={UserRoundPen} variant="secondary" disabled={bringing} onPress={() => void bring('swap')} />}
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
      ) : jobs.length && !working ? (
        <View style={styles.notice}>
          <Text variant="caption" style={styles.grow}>
            {waiting ? `${waiting} ${waiting === 1 ? 'shot waits' : 'shots wait'} for a turn. Keep MovieCrew open.` : 'Shots land here when they are done, or when you next open the app.'}
          </Text>
          {waiting ? <IconButton icon={X} variant="plain" label="Don’t make the waiting shots" onPress={() => void dropQueue(id)} /> : null}
        </View>
      ) : null}

      <View style={[styles.tools, { paddingBottom: insets.bottom + space.md }]}>
        {!clip ? null : title ? (
          <TitlePanel
            key={title.id}
            title={title}
            rate={rate}
            total={total}
            onTry={(t) => setDraft({ revision, command: { op: 'put_title', title: t } })}
            onKeep={(t, label) => (t.text.trim() ? settleOn({ op: 'put_title', title: t }, label) : setPanel({ title: t }))}
            onDelete={() => {
              close();
              if (seq.titles?.some((t) => t.id === title.id)) run([{ op: 'remove_title', title_id: title.id }], 'Delete title');
            }}
            onClose={close}
          />
        ) : panel === 'music' && music ? (
          <MusicPanel
            music={music}
            onTry={(m) => setDraft({ revision, command: { op: 'set_music', music: m } })}
            onKeep={(m, label) => settleOn({ op: 'set_music', music: m }, label)}
            onSwap={() => void chooseSong()}
            onDelete={() => {
              close();
              run([{ op: 'set_music', music: null }], 'Take music off');
            }}
            onClose={close}
          />
        ) : joined ? (
          <TransitionPanel
            clip={joined}
            first={into === 0}
            many={primary.length > 2}
            onTry={(transition) => setDraft({ revision, command: { op: 'edit_clip', clip_id: joined.id, patch: { transition } } })}
            onKeep={(transition, label) => keep(joined.id, { transition }, label)}
            onKeepAll={(transition, label) => run(primary.slice(1).map((c) => ({ op: 'edit_clip', clip_id: c.id, patch: { transition } })), label)}
            onClose={close}
          />
        ) : panel && typeof panel === 'string' && panel !== 'music' ? (
          <EditPanel
            panel={panel}
            clip={shown?.primary[index] ?? clip}
            rate={rate}
            canvas={seq.canvas}
            many={primary.length > 1}
            onTry={(patch) => setDraft({ revision, command: { op: 'edit_clip', clip_id: clip.id, patch } })}
            onKeep={(patch, label) => keep(clip.id, patch, label)}
            onKeepAll={(patch, label) => run(primary.map((c) => ({ op: 'edit_clip', clip_id: c.id, patch })), label, () => setFrame(0))}
            onCanvas={(canvas) => run([{ op: 'set_canvas', resolution: seq.canvas.resolution, ...canvas }], 'Change film shape')}
            onClose={close}
          />
        ) : (
          <>
            <View style={styles.tabs} accessibilityRole="tablist">
              <Tab label="Edit" on={tools === 'edit'} onPress={() => setTools('edit')} />
              <Tab label="Add" on={tools === 'add'} onPress={() => setTools('add')} />
              <Tab label="New shots" on={tools === 'make'} onPress={() => setTools('make')} />
            </View>
            {tools === 'edit' ? (
              <ScrollView key="edit" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.toolRow}>
                <ToolButton icon={SquareSplitHorizontal} label="Split" disabled={frame >= total || frame === starts[index]} onPress={split} />
                <ToolButton icon={Scissors} label="Trim" onPress={() => go('trim', { clip: clip.id })} />
                <ToolButton icon={Crop} label="Size" hint="Scale, move, rotate or mirror this clip" onPress={() => open('size')} />
                <ToolButton icon={Gauge} label={speedOf(clip) === 1 ? 'Speed' : `${speedOf(clip)}×`} hint="Slow this clip down or speed it up" onPress={() => open('speed')} />
                <ToolButton icon={clip.mute ? VolumeX : Volume2} label="Sound" onPress={() => open('sound')} />
                <ToolButton icon={Palette} label="Colour" onPress={() => open('colour')} />
                <ToolButton icon={CopyPlus} label="Duplicate" onPress={duplicate} />
                <ToolButton icon={ChevronsLeft} label="Earlier" disabled={index === 0} onPress={() => move(-1)} />
                <ToolButton icon={ChevronsRight} label="Later" disabled={index === primary.length - 1} onPress={() => move(1)} />
                <ToolButton icon={Ratio} label="Film shape" onPress={() => open('shape')} />
                <ToolButton icon={Trash2} label="Delete" tone="danger" onPress={() => run([{ op: 'remove_clip', clip_id: clip.id }], 'Delete clip', () => setFrame(starts[index]!))} />
              </ScrollView>
            ) : tools === 'add' ? (
              <ScrollView key="add" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.toolRow}>
                <ToolButton icon={Type} label="Title" hint="Writes over the film from here on" onPress={addTitle} />
                <ToolButton icon={Note} label="Music" hint="Plays a song from your phone under the film" disabled={bringing} onPress={() => (seq.music ? open('music') : void chooseSong())} />
                <ToolButton icon={Blend} label="Transition" hint={index === 0 ? 'How the film opens' : 'How the clip before turns into this one'} onPress={() => open({ into: clip.id })} />
                <ToolButton icon={Film} label="My video" hint="Adds a video from your gallery after this clip" disabled={bringing} onPress={() => void bring()} />
              </ScrollView>
            ) : (
              <ScrollView key="make" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.toolRow}>
                <ToolButton icon={RotateCcw} label="Try again" tone="accent" onPress={() => go('generate', { mode: 'again', clip: clip.id })} />
                <ToolButton icon={ListEnd} label="Next shot" onPress={() => go('generate', { mode: 'after', clip: clip.id })} />
                <ToolButton icon={UserRoundPen} label="Replace" hint="Puts someone else in this clip" onPress={() => go('swap', { clip: clip.id })} />
                {takes > 1 ? (
                  <ToolButton icon={Layers} label={`Take ${clip.active + 1} of ${takes}`} onPress={() => run([{ op: 'set_take', clip_id: clip.id, active: (clip.active + 1) % takes }], 'Switch take', () => setFrame(starts[index]!))} />
                ) : null}
                <ToolButton icon={ListStart} label="Shot before" onPress={() => go('generate', { mode: 'before', clip: clip.id })} />
                <ToolButton icon={PersonStanding} label="Movement" onPress={() => go('motion', { clip: clip.id })} />
              </ScrollView>
            )}
          </>
        )}
      </View>
    </View>
  );
}

function Tab({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  return (
    <ScalePressable accessibilityRole="tab" accessibilityLabel={label} accessibilityState={{ selected: on }} haptic="selection" onPress={onPress} style={[styles.tab, on && styles.tabOn]}>
      <Text variant="label" tone={on ? 'primary' : 'secondary'}>
        {label}
      </Text>
    </ScalePressable>
  );
}

/** The film's name, changed by typing over it. */
function Title({ film, title }: { film: string; title: string }) {
  const [text, setText] = useState(title);
  return (
    <TextInput
      value={text}
      onChangeText={setText}
      onEndEditing={() => (text.trim() === title ? undefined : void updateFilm(film, { title: text.trim() }))}
      placeholder="Name this film"
      placeholderTextColor={color.textSecondary}
      selectionColor={color.accent}
      returnKeyType="done"
      maxLength={60}
      accessibilityLabel="The film’s name"
      style={[type.cardTitle, lettering(text || 'A'), styles.title]}
    />
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.teal },
  center: { alignItems: 'center', justifyContent: 'center' },
  centerText: { textAlign: 'center' },
  grow: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: gutter, paddingBottom: space.md },
  title: { flex: 1, minWidth: 0, paddingHorizontal: space.xs, paddingVertical: 0, color: color.text },
  stage: { flex: 1, justifyContent: 'center' },
  line: { paddingHorizontal: gutter, paddingVertical: space.md, backgroundColor: color.vermilion },
  transport: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: gutter, paddingVertical: space.md },
  side: { flex: 1, flexDirection: 'row', alignItems: 'baseline', gap: space.xs },
  sideEnd: { justifyContent: 'flex-end', alignItems: 'center', gap: space.sm },
  clock: { fontVariant: ['tabular-nums'] },
  total: { color: color.text },
  start: { flex: 1, justifyContent: 'flex-end', paddingHorizontal: gutter, gap: space.md },
  notice: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 46, marginHorizontal: gutter, marginTop: space.sm, paddingLeft: space.lg, borderRadius: radius.md, backgroundColor: color.ink },
  tools: { paddingTop: space.md },
  tabs: { flexDirection: 'row', gap: space.lg, paddingHorizontal: gutter, paddingBottom: space.sm },
  tab: { minHeight: 34, justifyContent: 'center', borderBottomWidth: 3, borderBottomColor: 'transparent' },
  tabOn: { borderBottomColor: color.accent },
  toolRow: { paddingHorizontal: gutter, gap: space.sm, minWidth: '100%' },
});
