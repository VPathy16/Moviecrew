import { router, useLocalSearchParams } from 'expo-router';
import { Check, ChevronLeft, KeyRound, Paintbrush, PenLine, RefreshCw, Sparkles, X } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useCatalogue } from '@/api/queries';
import { useFilm, useFilmItems, useSequence, useStory } from '@/api/timeline';
import { Button } from '@/components/Button';
import { IconButton } from '@/components/IconButton';
import { LibraryTile } from '@/components/LibraryTile';
import { ScalePressable } from '@/components/Pressable';
import { Text } from '@/components/Text';
import { color, font, gutter, radius, space } from '@/design/tokens';
import type { Film } from '@/local/films';
import { useKeys } from '@/local/keys';
import { drawParts } from '@/local/library';
import { continueStory, editShot, rewriteScene, SCENES_AT_ONCE, stopWriting, useWriter, writeStory } from '@/local/story';
import { castItems } from '@/lib/library';
import { usd } from '@/lib/pricing';
import { plannedShots, shotsInHand, storyParts, whereToMake, type Scene, type Shot, type Story } from '@/lib/story';
import { PICTURE_USD } from '@/providers/openrouter';
import { useLibrary } from '@/state/library';

/** The film's scenes and shot list: Claude writes them, the person edits them, and any shot can be made from here. */
export default function StoryScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const film = useFilm(id).data;
  const catalogue = useCatalogue().data;
  const query = useStory(id);
  const story = query.data;
  const clips = useSequence(id).data?.sequence.primary ?? [];
  const items = useFilmItems(id).data ?? [];
  const hasKey = useKeys((k) => Boolean(k.anthropic));
  const { writing, failed } = useWriter();
  const [open, setOpen] = useState<string | null>(null);

  const mine = writing?.film === id ? writing : null;
  const problem = failed?.film === id ? failed.message : null;
  const ready = Boolean(film && catalogue) && !writing;
  const planned = plannedShots(story);
  const made = new Set(clips.map((c) => c.story_shot).filter(Boolean));
  const inHand = shotsInHand(clips, items);
  const unwritten = story?.scenes.filter((s) => !s.shots).length ?? 0;

  const write = () => film && catalogue && void writeStory(film, catalogue);

  const askRewrite = () =>
    Alert.alert('Rewrite the whole story?', 'Claude writes new scenes and shots, and your edits here are lost. Clips on the timeline stay.', [
      { text: 'Keep this one', style: 'cancel' },
      { text: 'Rewrite', style: 'destructive', onPress: write },
    ]);

  const askRewriteScene = (scene: Scene) =>
    Alert.alert('Rewrite this scene’s shots?', 'Your edits to them are lost. Clips on the timeline stay.', [
      { text: 'Keep them', style: 'cancel' },
      { text: 'Rewrite', style: 'destructive', onPress: () => film && catalogue && void rewriteScene(film, catalogue, scene.id) },
    ]);

  const make = (shot: Shot) => {
    const at = whereToMake(planned, clips, shot.id);
    router.push({ pathname: '/film/[id]/generate', params: { id, mode: at.mode, clip: at.clip, shot: shot.id } });
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top + space.sm }]}>
      <View style={styles.header}>
        <IconButton icon={ChevronLeft} label="Back" onPress={() => router.back()} />
        <Text variant="headline" style={styles.title}>
          Story
        </Text>
        {story ? <IconButton icon={RefreshCw} label="Rewrite the story" disabled={!ready || !hasKey} onPress={askRewrite} /> : <View style={styles.spacer} />}
      </View>

      <ScrollView
        contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + space.huge }]}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        {mine ? <Writing story={story ?? null} scene={mine.scene} /> : null}

        {problem && !mine ? (
          <View style={styles.problem} accessibilityRole="alert">
            <Text variant="bodyStrong" tone="danger">
              The crew stopped
            </Text>
            <Text variant="caption" tone="secondary">
              {problem}
            </Text>
          </View>
        ) : null}

        {query.isPending ? <ActivityIndicator color={color.accent} /> : null}

        {!query.isPending && !story && !mine ? (
          <View style={styles.start}>
            <Text variant="title">{film?.logline}</Text>
            <Text variant="body" tone="secondary">
              Claude turns this into scenes and a shot list you can change, in your genre and your director’s style.
            </Text>
            {hasKey ? (
              <>
                <Button title="Write the story" icon={PenLine} disabled={!ready} onPress={write} />
                <Text variant="caption" tone="tertiary" style={styles.footnote}>
                  Billed to your Anthropic key.
                </Text>
              </>
            ) : (
              <>
                <Button title="Add your Anthropic key" icon={KeyRound} onPress={() => router.push('/settings')} />
                <Text variant="caption" tone="tertiary" style={styles.footnote}>
                  Claude writes with your own Anthropic account.
                </Text>
              </>
            )}
          </View>
        ) : null}

        {story ? (
          <>
            <View style={styles.intro}>
              <Text variant="hero">{story.title}</Text>
              <Text variant="body" tone="secondary">
                {story.look}
              </Text>
            </View>

            {film ? <Cast film={film} story={story} /> : null}

            {story.scenes.map((scene, i) => (
              <View key={scene.id} style={styles.scene}>
                <View style={styles.sceneHead}>
                  <View style={{ flex: 1, gap: space.xs }}>
                    <Text variant="label" tone="accent" caps>
                      Scene {i + 1} · {scene.shots ? scene.shots.reduce((sum, s) => sum + s.seconds, 0) : scene.seconds} sec
                    </Text>
                    <Text variant="cardTitle">{scene.title}</Text>
                  </View>
                  {scene.shots ? (
                    <IconButton icon={RefreshCw} variant="plain" label={`Rewrite scene ${i + 1}’s shots`} disabled={!ready || !hasKey} onPress={() => askRewriteScene(scene)} />
                  ) : null}
                </View>
                <Text variant="body" tone="secondary">
                  {scene.summary}
                </Text>
                {scene.shots ? (
                  <View style={styles.shots}>
                    {scene.shots.map((shot, n) => (
                      <ShotRow
                        key={shot.id}
                        film={id}
                        shot={shot}
                        number={n + 1}
                        divided={n > 0}
                        speaker={story.characters.find((c) => c.id === shot.speaker_id)?.name}
                        state={made.has(shot.id) ? 'made' : inHand.has(shot.id) ? 'making' : 'planned'}
                        open={open === shot.id}
                        onToggle={() => setOpen(open === shot.id ? null : shot.id)}
                        onMake={() => make(shot)}
                      />
                    ))}
                  </View>
                ) : (
                  <Text variant="caption" tone="tertiary">
                    {mine?.scene === scene.id ? 'Writing its shots now' : 'Shots not written yet'}
                  </Text>
                )}
              </View>
            ))}

            {unwritten && !mine ? (
              <Button
                title={unwritten === 1 ? 'Write the last scene’s shots' : `Write the next ${Math.min(unwritten, SCENES_AT_ONCE)} scenes’ shots`}
                icon={PenLine}
                disabled={!ready || !hasKey}
                onPress={() => film && catalogue && void continueStory(film, catalogue)}
              />
            ) : null}

            <Text variant="caption" tone="tertiary" style={styles.footnote}>
              Writing so far: about {usd(story.cost_usd)} on your Anthropic key
            </Text>
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}

function Writing({ story, scene }: { story: Story | null; scene: string | null }) {
  const at = story?.scenes.findIndex((s) => s.id === scene) ?? -1;
  return (
    <View style={styles.writing} accessibilityLiveRegion="polite">
      <ActivityIndicator color={color.accent} />
      <View style={{ flex: 1, gap: space.xxs }}>
        <Text variant="headline">{at < 0 ? 'Writing the story' : `Writing scene ${at + 1} of ${story!.scenes.length}`}</Text>
        <Text variant="caption" tone="secondary">
          Keep MovieCrew open. Finished scenes are saved as they come.
        </Text>
      </View>
      <IconButton icon={X} label="Stop writing" onPress={stopWriting} />
    </View>
  );
}

type RowProps = {
  film: string;
  shot: Shot;
  number: number;
  divided: boolean;
  speaker?: string;
  state: 'planned' | 'making' | 'made';
  open: boolean;
  onToggle: () => void;
  onMake: () => void;
};

function ShotRow({ film, shot, number, divided, speaker, state, open, onToggle, onMake }: RowProps) {
  return (
    <View style={[styles.shot, divided && styles.divided]}>
      <View style={styles.shotHead}>
        <ScalePressable
          accessibilityRole="button"
          accessibilityLabel={`Shot ${number}, ${shot.seconds} seconds. ${shot.summary}`}
          accessibilityHint={open ? 'Closes the shot' : 'Opens the shot to edit it'}
          accessibilityState={{ expanded: open }}
          onPress={onToggle}
          style={styles.shotTap}
        >
          <Text variant="numeric" tone="tertiary" style={styles.number}>
            {number}
          </Text>
          <View style={{ flex: 1, gap: space.xxs }}>
            <Text variant="bodyStrong">{shot.summary}</Text>
            <Text variant="caption" tone="secondary" numberOfLines={2}>
              {shot.seconds}s{shot.line ? ` · ${speaker ? `${speaker}: ` : ''}“${shot.line}”` : ''}
            </Text>
          </View>
        </ScalePressable>
        {state === 'making' ? (
          <View style={styles.badge} accessibilityLabel="Being made">
            <ActivityIndicator color={color.accent} />
          </View>
        ) : state === 'made' ? (
          <View style={styles.badge} accessibilityLabel="On the timeline">
            <Check size={19} strokeWidth={2.4} color={color.success} />
          </View>
        ) : (
          <IconButton icon={Sparkles} label={`Generate shot ${number}`} onPress={onMake} />
        )}
      </View>
      {open ? (
        <View style={styles.editor}>
          <Words label="What happens" value={shot.prompt} onSave={(prompt) => editShot(film, shot.id, { prompt })} />
          <Words label={speaker ? `${speaker} says` : 'Spoken line'} value={shot.line} placeholder="Nobody speaks" onSave={(line) => editShot(film, shot.id, { line })} />
        </View>
      ) : null}
    </View>
  );
}

/** Text that saves itself shortly after the last keystroke, and when it closes. */
function Words({ label, value, placeholder, onSave }: { label: string; value: string; placeholder?: string; onSave: (text: string) => Promise<unknown> }) {
  const [text, setText] = useState(value);
  const unsaved = useRef<{ timer: ReturnType<typeof setTimeout>; save: () => void } | null>(null);

  useEffect(
    () => () => {
      if (!unsaved.current) return;
      clearTimeout(unsaved.current.timer);
      unsaved.current.save();
    },
    [],
  );

  const change = (next: string) => {
    setText(next);
    if (unsaved.current) clearTimeout(unsaved.current.timer);
    const save = () => {
      unsaved.current = null;
      // The shot can be gone if the scene was rewritten meanwhile; there is nothing left to save then.
      onSave(next).catch(() => undefined);
    };
    unsaved.current = { save, timer: setTimeout(save, 400) };
  };

  return (
    <View style={styles.words}>
      <Text variant="label" tone="tertiary" caps>
        {label}
      </Text>
      <TextInput
        value={text}
        onChangeText={change}
        multiline
        placeholder={placeholder}
        placeholderTextColor={color.textTertiary}
        selectionColor={color.accent}
        textAlignVertical="top"
        accessibilityLabel={label}
        style={styles.input}
      />
    </View>
  );
}

/** Everyone and everything in the story. Tapping one gives it a picture; the button draws all that have none. */
function Cast({ film, story }: { film: Film; story: Story }) {
  const library = useLibrary((s) => s.items);
  const drawing = useLibrary((s) => s.drawing);
  const cast = castItems(film.cast, library);
  const parts = storyParts(story).map((p) => ({ ...p, item: cast.find((c) => c.ref === p.ref)?.item ?? null }));
  const missing = parts.filter((p) => !p.item && p.look.trim());
  const failed = useLibrary((s) => parts.map((p) => p.item && s.failed[p.item.id]).find(Boolean));
  const busy = parts.some((p) => p.item && drawing[p.item.id]);
  if (!parts.length) return null;

  return (
    <View style={styles.scene}>
      <Text variant="cardTitle">Cast and places</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.bleed} contentContainerStyle={styles.cast}>
        {parts.map((p) => (
          <LibraryTile
            key={p.ref}
            kind={p.kind}
            name={p.name}
            item={p.item}
            hint={p.item?.picture ? 'Opens the picture' : 'Add a picture'}
            onPress={() => router.push({ pathname: '/film/[id]/cast', params: { id: film.id, part: p.ref } })}
          />
        ))}
      </ScrollView>
      {failed ? (
        <Text variant="caption" tone="danger" accessibilityRole="alert">
          {failed}
        </Text>
      ) : null}
      {missing.length && !busy ? (
        <>
          <Button title={`Draw ${missing.length === 1 ? missing[0]!.name : `all ${missing.length}`} · ${usd(missing.length * PICTURE_USD)}`} icon={Paintbrush} variant="secondary" onPress={() => void drawParts(film.id, missing, story.look)} />
          <Text variant="caption" tone="tertiary" style={styles.footnote}>
            With a picture, they look the same in every new shot.
          </Text>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: gutter },
  title: { flex: 1, textAlign: 'center' },
  spacer: { width: 40 },
  body: { paddingHorizontal: gutter, paddingTop: space.xxl, gap: space.xxxl },
  start: { gap: space.xl },
  intro: { gap: space.md },
  footnote: { textAlign: 'center' },
  problem: { padding: space.lg, borderRadius: radius.lg, backgroundColor: color.surface, gap: space.xs },
  writing: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg, borderRadius: radius.lg, backgroundColor: color.surface },
  scene: { gap: space.md },
  bleed: { marginHorizontal: -gutter },
  cast: { gap: space.md, paddingHorizontal: gutter },
  sceneHead: { flexDirection: 'row', alignItems: 'flex-end', gap: space.sm },
  shots: {
    backgroundColor: color.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairline,
    paddingHorizontal: space.lg,
  },
  shot: { paddingVertical: space.md, gap: space.md },
  divided: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.hairline },
  shotHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  shotTap: { flex: 1, flexDirection: 'row', gap: space.md, alignItems: 'flex-start' },
  number: { width: 20 },
  badge: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  editor: { gap: space.lg, paddingBottom: space.sm },
  words: { gap: space.xs },
  input: { color: color.text, fontFamily: font.regular, fontSize: 15, lineHeight: 21, padding: space.md, borderRadius: radius.md, backgroundColor: color.surfaceRaised },
});
