import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { Check, ChevronLeft, Clapperboard, Paintbrush, PenLine, RefreshCw, Square } from 'lucide-react-native';
import { useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useCatalogue } from '@/api/queries';
import { useShotPlan } from '@/api/shotPlan';
import { useFilm, useFilmItems, useSequence, useStory } from '@/api/timeline';
import { Button } from '@/components/Button';
import { IconButton } from '@/components/IconButton';
import { LibraryTile } from '@/components/LibraryTile';
import { ScalePressable } from '@/components/Pressable';
import { Text } from '@/components/Text';
import { color, gutter, hitTarget, radius, space, type Block } from '@/design/tokens';
import { makeBoard, stopBoard, useBoard } from '@/local/board';
import type { Film } from '@/local/films';
import { queueShots } from '@/local/jobs';
import { useKeys } from '@/local/keys';
import { pictureUri } from '@/local/media';
import { rewriteScene, SCENES_AT_ONCE, useWriter, writeStory } from '@/local/story';
import { boardEstimate } from '@/lib/board';
import { castItems } from '@/lib/library';
import { blockAt, LOOKS } from '@/lib/looks';
import { usd } from '@/lib/pricing';
import { boardPicture, plannedShots, shotsInHand, storyParts, type PlannedShot, type Scene, type Story } from '@/lib/story';
import { PICTURE_USD, SHEET_USD } from '@/providers/openrouter';
import { useLibrary } from '@/state/library';

type ShotState = 'planned' | 'making' | 'made';

/** The film as pictures, scene by scene. The person fixes what is wrong and picks what becomes video. */
export default function Board() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const film = useFilm(id).data;
  const catalogue = useCatalogue().data;
  const director = catalogue?.director_styles.find((d) => d.id === film?.director);
  const query = useStory(id);
  const story = query.data;
  const clips = useSequence(id).data?.sequence.primary ?? [];
  const items = useFilmItems(id).data ?? [];
  const hasKey = useKeys((k) => k.openrouter !== null);
  const board = useBoard();
  const writer = useWriter();
  const { plan, loading, offline } = useShotPlan(id);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [problem, setProblem] = useState<string | null>(null);

  const running = board.running?.film === id ? board.running : null;
  const writing = writer.writing?.film === id ? writer.writing : null;
  const busy = Boolean(running || writing);
  const failed = problem ?? [board.failed, writer.failed].find((f) => f?.film === id)?.message;
  const elsewhere = Boolean(board.running ?? writer.writing) && !busy;

  const planned = plannedShots(story);
  const made = new Set(clips.map((c) => c.story_shot).filter(Boolean));
  const inHand = shotsInHand(clips, items);
  const undrawn = planned.filter((p) => !boardPicture(p.shot) && !made.has(p.shot.id)).length;
  const unwritten = story?.scenes.filter((s) => !s.shots).slice(0, SCENES_AT_ONCE) ?? [];
  const free = planned.filter((p) => boardPicture(p.shot) && !inHand.has(p.shot.id));
  const chosen = free.filter((p) => picked.has(p.shot.id));
  const plans = chosen.map(plan);
  const cost = plans.reduce((sum, p) => sum + (p?.cost ?? 0), 0);

  const draw = () => {
    if (!hasKey) return router.push('/settings');
    setProblem(null);
    if (film && catalogue) void makeBoard(film, catalogue);
  };

  const askRewrite = () =>
    Alert.alert('Write a new story?', 'You get new scenes and new pictures, and your changes here are lost. Clips on the timeline stay.', [
      { text: 'Keep this one', style: 'cancel' },
      { text: 'Write a new one', style: 'destructive', onPress: () => film && catalogue && void writeStory(film, catalogue) },
    ]);

  const askRewriteScene = (scene: Scene) =>
    Alert.alert('Write this scene again?', 'It gets new shots, and its pictures are lost. Clips on the timeline stay.', [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Write it again', style: 'destructive', onPress: () => film && catalogue && void rewriteScene(film, catalogue, scene.id) },
    ]);

  const toggle = (shot: string) => {
    const next = new Set(picked);
    if (!next.delete(shot)) next.add(shot);
    setPicked(next);
  };

  const make = async () => {
    const ready = plans.flatMap((p) => (p ? [p.request] : []));
    if (!hasKey) return router.push('/settings');
    if (ready.length < chosen.length) return setProblem(offline ? 'Couldn’t load OpenRouter’s models. Check your connection.' : 'No video model on OpenRouter can make these shots right now.');
    setPicked(new Set());
    try {
      await queueShots(id, ready);
      router.push({ pathname: '/film/[id]/timeline', params: { id } });
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'The shots couldn’t be started.');
    }
  };

  if (query.isPending || !film) {
    return (
      <View style={[styles.root, styles.center]}>
        <ActivityIndicator color={color.accent} />
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <View style={[styles.header, { paddingTop: insets.top + space.sm }]}>
        <IconButton icon={ChevronLeft} label="Back" onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} />
        <View style={styles.grow} />
        {story ? <IconButton icon={PenLine} label="Write a new story" disabled={busy || elsewhere || !hasKey} onPress={askRewrite} /> : null}
        {clips.length || items.length ? <IconButton icon={Clapperboard} label="Open the timeline" variant="accent" onPress={() => router.push({ pathname: '/film/[id]/timeline', params: { id } })} /> : null}
      </View>

      <ScrollView contentContainerStyle={{ paddingBottom: space.xxl }} showsVerticalScrollIndicator={false}>
        <View style={styles.intro}>
          <Text variant="hero" accessibilityRole="header">
            {film.title || story?.title}
          </Text>
          <Text variant="body" tone="secondary" numberOfLines={story ? 3 : undefined}>
            {film.logline}
          </Text>
        </View>
        {story ? (
          <Cast film={film} story={story} />
        ) : (
          <View style={styles.style}>
            <Image source={LOOKS[film.director]} style={styles.stylePicture} contentFit="cover" />
            <Text variant="caption" tone="secondary" style={styles.centerText}>
              Shot in the style of {director?.label ?? 'your director'}. The pictures appear here, scene by scene.
            </Text>
          </View>
        )}
        {story?.scenes.map((scene, i) => (
          <SceneBand
            key={scene.id}
            film={film}
            scene={scene}
            number={i + 1}
            block={blockAt(i)}
            shots={planned.filter((p) => p.scene.id === scene.id)}
            picked={picked}
            drawing={board.drawing}
            stateOf={(shot) => (made.has(shot) ? 'made' : inHand.has(shot) ? 'making' : 'planned')}
            writing={writing?.scene === scene.id}
            canRewrite={!busy && !elsewhere && hasKey}
            onRewrite={() => askRewriteScene(scene)}
            onToggle={toggle}
          />
        ))}
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: insets.bottom + space.lg }]}>
        {failed && !busy ? (
          <Text variant="caption" tone="danger" accessibilityRole="alert">
            {failed}
          </Text>
        ) : null}
        {elsewhere ? (
          <Text variant="caption" tone="secondary">
            Your other film is being drawn. This one can go next.
          </Text>
        ) : null}
        {busy ? (
          <Working story={story ?? null} scene={writing?.scene ?? null} running={running} />
        ) : chosen.length ? (
          <Button title={`Make ${chosen.length} ${chosen.length === 1 ? 'shot' : 'shots'}`} detail={cost ? usd(cost) : undefined} icon={Clapperboard} loading={loading} onPress={() => void make()} />
        ) : !story ? (
          <Button title="See it as pictures" detail={`about ${usd(boardEstimate(film.minutes, PICTURE_USD, SHEET_USD))}`} disabled={elsewhere} onPress={draw} />
        ) : undrawn ? (
          <Button title={`Draw ${undrawn} ${undrawn === 1 ? 'storyboard' : 'storyboards'}`} detail={`about ${usd(undrawn * SHEET_USD)}`} icon={Paintbrush} disabled={elsewhere} onPress={draw} />
        ) : null}
        {!busy && free.length && !chosen.length ? (
          <>
            <Text variant="caption" tone="secondary" style={styles.centerText}>
              Tick the storyboards you want as video. You see the price first.
            </Text>
            <Button title={free.length === 1 ? 'Tick it' : `Tick all ${free.length}`} icon={Check} variant="secondary" onPress={() => setPicked(new Set(free.map((p) => p.shot.id)))} />
          </>
        ) : null}
        {!busy && story && !undrawn && !chosen.length && unwritten.length ? (
          <Button
            title={unwritten.length === 1 ? 'Draw the last scene' : `Draw the next ${unwritten.length} scenes`}
            detail={`about ${usd(boardEstimate(unwritten.reduce((sum, s) => sum + s.seconds, 0) / 60, PICTURE_USD, SHEET_USD))}`}
            disabled={elsewhere}
            onPress={draw}
          />
        ) : null}
        {!busy && story && !undrawn && !free.length && !unwritten.length && (clips.length || items.length) ? (
          <Button title="Open the timeline" icon={Clapperboard} onPress={() => router.push({ pathname: '/film/[id]/timeline', params: { id } })} />
        ) : null}
      </View>
    </View>
  );
}

function Working({ story, scene, running }: { story: Story | null; scene: string | null; running: { step: string; done: number; total: number; stopping: boolean } | null }) {
  const at = story?.scenes.findIndex((s) => s.id === scene) ?? -1;
  const step = running?.step ?? 'story';
  const title = running?.stopping
    ? 'Stopping'
    : step === 'cast'
      ? 'Drawing the cast and places'
      : step === 'stills'
        ? `Drawing ${Math.min(running!.done + 1, running!.total)} of ${running!.total}`
        : step === 'poster'
          ? 'Painting the poster'
          : at < 0
            ? 'Writing the story'
            : `Writing scene ${at + 1} of ${story!.scenes.length}`;
  const part = step === 'stills' && running?.total ? running.done / running.total : 0;
  return (
    <View style={styles.working} accessibilityLiveRegion="polite">
      <View style={[styles.progress, { width: `${part * 100}%` }]} />
      <ActivityIndicator color={color.cream} />
      <View style={styles.grow}>
        <Text variant="button">{title}</Text>
        <Text variant="caption">{running?.stopping ? 'The pictures already started are finished and kept.' : 'Keep MovieCrew open. Everything is saved as it comes.'}</Text>
      </View>
      {running?.stopping ? null : <IconButton icon={Square} label="Stop" variant="ink" onPress={stopBoard} />}
    </View>
  );
}

type BandProps = {
  film: Film;
  scene: Scene;
  number: number;
  block: Block;
  shots: PlannedShot[];
  picked: ReadonlySet<string>;
  drawing: Record<string, true>;
  stateOf: (shot: string) => ShotState;
  writing: boolean;
  canRewrite: boolean;
  onRewrite: () => void;
  onToggle: (shot: string) => void;
};

function SceneBand({ film, scene, number, block, shots, picked, drawing, stateOf, writing, canRewrite, onRewrite, onToggle }: BandProps) {
  const { width } = useWindowDimensions();
  const [w = 16, h = 9] = film.aspect_ratio.split(':').map(Number);
  const across = w > h ? 2 : 3;
  const card = Math.floor((width - gutter * 2 - space.md * (across - 1)) / across);
  const seconds = shots.length ? shots.reduce((sum, p) => sum + p.shot.seconds, 0) : scene.seconds;
  return (
    <View style={[styles.band, { backgroundColor: block.fill }]}>
      <View style={styles.bandHead}>
        <View style={styles.grow}>
          <Text variant="label" style={{ color: block.ink }}>
            Scene {number}, {Math.round(seconds)} seconds
          </Text>
          <Text variant="title" style={{ color: block.ink }}>
            {scene.title}
          </Text>
        </View>
        {scene.shots ? <IconButton icon={RefreshCw} label={`Write scene ${number} again`} variant="ink" disabled={!canRewrite} onPress={onRewrite} /> : null}
      </View>
      {scene.shots ? (
        <View style={styles.cards}>
          {shots.map((p) => (
            <ShotCard
              key={p.shot.id}
              planned={p}
              width={card}
              height={(card * h) / w}
              ink={block.ink}
              state={stateOf(p.shot.id)}
              drawing={Boolean(drawing[p.shot.id])}
              picked={picked.has(p.shot.id)}
              onOpen={() => router.push({ pathname: '/film/[id]/shot', params: { id: film.id, shot: p.shot.id } })}
              onToggle={() => onToggle(p.shot.id)}
            />
          ))}
        </View>
      ) : (
        <Text variant="body" style={{ color: block.ink }}>
          {writing ? 'Its shots are being written.' : scene.summary}
        </Text>
      )}
    </View>
  );
}

type CardProps = { planned: PlannedShot; width: number; height: number; ink: string; state: ShotState; drawing: boolean; picked: boolean; onOpen: () => void; onToggle: () => void };

function ShotCard({ planned: { shot, number }, width, height, ink, state, drawing, picked, onOpen, onToggle }: CardProps) {
  const picture = boardPicture(shot);
  return (
    <View style={{ width, gap: space.xs }}>
      <ScalePressable
        accessibilityRole="button"
        accessibilityLabel={`Shot ${number}. ${shot.summary}`}
        accessibilityHint="Opens the shot to change it"
        onPress={onOpen}
        style={[styles.picture, { width, height }, picked && styles.picked]}
      >
        {picture ? <Image source={{ uri: pictureUri(picture) }} style={StyleSheet.absoluteFill} contentFit={shot.sheet ? 'contain' : 'cover'} transition={200} /> : null}
        {drawing ? (
          <View style={styles.veil}>
            <ActivityIndicator color={color.accent} />
          </View>
        ) : picture ? null : (
          <Paintbrush size={22} color={color.textTertiary} strokeWidth={2} />
        )}
      </ScalePressable>
      {state === 'planned' && picture && !drawing ? (
        <ScalePressable
          accessibilityRole="checkbox"
          accessibilityLabel={`Make shot ${number} into video`}
          accessibilityState={{ checked: picked }}
          haptic="selection"
          onPress={onToggle}
          style={styles.tick}
        >
          <View style={[styles.tickBox, picked && styles.ticked]}>{picked ? <Check size={18} strokeWidth={3.2} color={color.ink} /> : null}</View>
        </ScalePressable>
      ) : state === 'planned' ? null : (
        <View style={styles.tag}>
          {state === 'making' ? <ActivityIndicator size="small" color={color.accent} /> : <Check size={14} strokeWidth={3} color={color.success} />}
          <Text variant="caption">{state === 'making' ? 'Filming' : 'In the film'}</Text>
        </View>
      )}
      <Text variant="caption" numberOfLines={2} style={{ color: ink }}>
        {shot.summary}
      </Text>
    </View>
  );
}

/** Everyone and everything in the story. Tapping one changes who plays it, or how it looks. */
function Cast({ film, story }: { film: Film; story: Story }) {
  const library = useLibrary((s) => s.items);
  const cast = castItems(film.cast, library);
  const parts = storyParts(story);
  if (!parts.length) return null;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.cast}>
      {parts.map((p) => {
        const item = cast.find((c) => c.ref === p.ref)?.item ?? null;
        return (
          <LibraryTile
            key={p.ref}
            kind={p.kind}
            name={p.name}
            item={item}
            hint={item?.picture ? 'Opens the picture' : 'Add a picture'}
            onPress={() => router.push({ pathname: '/film/[id]/cast', params: { id: film.id, part: p.ref } })}
          />
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg },
  center: { alignItems: 'center', justifyContent: 'center' },
  centerText: { textAlign: 'center' },
  grow: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: gutter, paddingBottom: space.sm },
  intro: { paddingHorizontal: gutter, paddingTop: space.sm, paddingBottom: space.xl, gap: space.xs },
  style: { paddingHorizontal: gutter, gap: space.md },
  stylePicture: { width: '100%', aspectRatio: 1, borderRadius: radius.lg },
  cast: { gap: space.md, paddingHorizontal: gutter, paddingBottom: space.xl },
  band: { paddingHorizontal: gutter, paddingTop: space.xl, paddingBottom: space.xxl, gap: space.lg },
  bandHead: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  cards: { flexDirection: 'row', flexWrap: 'wrap', columnGap: space.md, rowGap: space.lg },
  picture: { borderRadius: radius.md, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: color.ink },
  picked: { borderWidth: 4, borderColor: color.cream },
  veil: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', backgroundColor: color.scrim },
  tick: { position: 'absolute', top: 0, right: 0, width: hitTarget, height: hitTarget, alignItems: 'center', justifyContent: 'center' },
  tickBox: { width: 28, height: 28, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center', borderWidth: 2.5, borderColor: color.cream, backgroundColor: color.scrim },
  ticked: { backgroundColor: color.marigold, borderColor: color.marigold },
  tag: { position: 'absolute', top: space.sm, left: space.sm, flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingHorizontal: space.sm, height: 26, borderRadius: radius.sm, backgroundColor: color.ink },
  footer: { gap: space.md, paddingHorizontal: gutter, paddingTop: space.md, backgroundColor: color.bg },
  working: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md, paddingLeft: space.lg, borderRadius: radius.lg, overflow: 'hidden', backgroundColor: color.vermilion },
  progress: { position: 'absolute', left: 0, top: 0, bottom: 0, backgroundColor: color.onBlock },
});
