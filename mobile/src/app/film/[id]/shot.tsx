import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { Clapperboard, Paintbrush, SlidersHorizontal } from 'lucide-react-native';
import { useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useShotPlan } from '@/api/shotPlan';
import { useFilm, useFilmItems, useSequence, useStory } from '@/api/timeline';
import { Button } from '@/components/Button';
import { SheetHeader } from '@/components/SheetHeader';
import { Text } from '@/components/Text';
import { Words } from '@/components/Words';
import { color, gutter, radius, space } from '@/design/tokens';
import { redraw, useBoard } from '@/local/board';
import { queueShots } from '@/local/jobs';
import { useKeys } from '@/local/keys';
import { pictureUri } from '@/local/media';
import { editShot } from '@/local/story';
import { usd } from '@/lib/pricing';
import { sheetLayout } from '@/lib/board';
import { boardPicture, plannedShots, shotsInHand, whereToMake } from '@/lib/story';
import { SHEET_USD } from '@/providers/openrouter';

/** One planned shot: its picture, its words, and making it. */
export default function ShotSheet() {
  const { id, shot: shotId } = useLocalSearchParams<{ id: string; shot: string }>();
  const insets = useSafeAreaInsets();
  const film = useFilm(id).data;
  const story = useStory(id).data;
  const clips = useSequence(id).data?.sequence.primary ?? [];
  const items = useFilmItems(id).data ?? [];
  const hasKey = useKeys((k) => k.openrouter !== null);
  const drawing = useBoard((s) => Boolean(s.drawing[shotId]));
  const failed = useBoard((s) => (s.failed?.film === id ? s.failed.message : null));
  const { plan, loading } = useShotPlan(id);
  const [error, setError] = useState<string | null>(null);

  const planned = plannedShots(story);
  const mine = planned.find((p) => p.shot.id === shotId);
  if (!film || !story || !mine) return null;
  const { shot } = mine;
  const inHand = shotsInHand(clips, items).has(shotId);
  const speaker = story.characters.find((c) => c.id === shot.speaker_id)?.name;
  const picture = boardPicture(shot);
  // A sheet is shown whole, in its own shape; an older still in the film's.
  const [w = 16, h = 9] = (shot.sheet ? sheetLayout(shot.seconds, film.aspect_ratio).ratio : film.aspect_ratio).split(':').map(Number);
  const video = plan(mine);
  const problem = error ?? failed;

  const draw = () => {
    if (!hasKey) return router.push('/settings');
    void redraw(id, shotId);
  };

  const make = async () => {
    if (!hasKey) return router.push('/settings');
    if (!video) return;
    try {
      await queueShots(id, [video.request]);
      router.back();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The shot couldn’t be started.');
    }
  };

  const adjust = () => {
    const at = whereToMake(planned, clips, shotId);
    router.replace({ pathname: '/film/[id]/generate', params: { id, mode: at.mode, clip: at.clip, shot: shotId } });
  };

  return (
    <View style={{ flex: 1 }}>
      <SheetHeader title={`Scene ${mine.sceneNumber}, shot ${mine.number}`} subtitle={`${shot.seconds} seconds. ${shot.summary}`} />
      <ScrollView contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + space.xxl }]} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
        <View style={[styles.picture, w >= h ? { aspectRatio: w / h } : { height: 360, aspectRatio: w / h, alignSelf: 'center' }]}>
          {picture ? (
            <Image
              source={{ uri: pictureUri(picture) }}
              style={StyleSheet.absoluteFill}
              contentFit={shot.sheet ? 'contain' : 'cover'}
              transition={200}
              accessibilityLabel={shot.sheet ? 'Storyboard of the whole shot, panel by panel' : undefined}
            />
          ) : null}
          {drawing ? (
            <View style={styles.veil}>
              <ActivityIndicator color={color.accent} />
              <Text variant="caption">Drawing</Text>
            </View>
          ) : picture ? null : (
            <Paintbrush size={30} color={color.textTertiary} strokeWidth={1.8} />
          )}
        </View>
        {inHand ? (
          <Text variant="body" tone="secondary">
            This shot is being made or already in your film. Try again on the timeline makes another take.
          </Text>
        ) : (
          <>
            <Button title="Make this shot" detail={video?.cost ? usd(video.cost) : undefined} icon={Clapperboard} loading={Boolean(picture) && loading} disabled={!video || drawing} onPress={() => void make()} />
            <Button title={video ? video.name : 'Choose the model'} detail={video ? `${video.request.duration_s}s, ${video.request.resolution}` : undefined} icon={SlidersHorizontal} variant="secondary" accessibilityHint="Changes the model, length and sound" onPress={adjust} />
          </>
        )}
        <Button title={shot.sheet ? 'Draw the storyboard again' : 'Draw the storyboard'} detail={usd(SHEET_USD)} icon={Paintbrush} variant="secondary" disabled={drawing} onPress={draw} />
        {problem ? (
          <Text variant="caption" tone="danger" accessibilityRole="alert">
            {problem}
          </Text>
        ) : null}
        <Words label="What happens" value={shot.prompt} onSave={(prompt) => editShot(id, shotId, { prompt })} />
        <Words label="Where everyone is" value={shot.staging} placeholder="Meera near on the left, facing right. Ravi behind her in the doorway." onSave={(staging) => editShot(id, shotId, { staging })} />
        <Words label="Framing" value={shot.framing} placeholder="Medium close-up at eye level" onSave={(framing) => editShot(id, shotId, { framing })} />
        <Words label="Light" value={shot.light} placeholder="One warm bulb above left, the rest dark" onSave={(light) => editShot(id, shotId, { light })} />
        <Words label="Camera" value={shot.camera} placeholder="Holds still" onSave={(camera) => editShot(id, shotId, { camera })} />
        <Words label={speaker ? `${speaker} says` : 'Spoken line'} value={shot.line} placeholder="Nobody speaks" onSave={(line) => editShot(id, shotId, { line })} />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: gutter, gap: space.lg },
  picture: { borderRadius: radius.lg, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: color.surface },
  veil: { ...StyleSheet.absoluteFill, gap: space.sm, alignItems: 'center', justifyContent: 'center', backgroundColor: color.scrim },
});
