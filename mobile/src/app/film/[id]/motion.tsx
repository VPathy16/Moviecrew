import { useQuery } from '@tanstack/react-query';
import * as Crypto from 'expo-crypto';
import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useVideoPlayer, VideoView } from 'expo-video';
import { Film, Images, Sparkles, Video, X } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useCatalogue } from '@/api/queries';
import { useFilm, useSequence, useStartShot, useVideoModels } from '@/api/timeline';
import { Button } from '@/components/Button';
import { ChoiceRow } from '@/components/ChoiceRow';
import { Field } from '@/components/Field';
import { IconButton } from '@/components/IconButton';
import { PerformerPicker } from '@/components/PerformerPicker';
import { ScalePressable } from '@/components/Pressable';
import { SheetHeader } from '@/components/SheetHeader';
import { Text } from '@/components/Text';
import { TrimTrack } from '@/components/timeline/TrimTrack';
import { color, font, gutter, radius, space } from '@/design/tokens';
import type { ShotRequest } from '@/local/jobs';
import { useKeys } from '@/local/keys';
import { mediaUri, pictureUri } from '@/local/media';
import { bringMovement, rescueMovement, shotLink } from '@/local/motion';
import type { From } from '@/local/pick';
import { useTile } from '@/local/useTile';
import { pickRatio, pickResolution, sortResolutions } from '@/lib/generate';
import { MOTION_MAX, MOTION_MIN, motionModels, motionPrompt, motionSeconds, takesInline } from '@/lib/motion';
import { usd } from '@/lib/pricing';
import { activeTake, toFrames, toSeconds } from '@/lib/timeline';
import type { Range } from '@/lib/trim';
import { shotPrice } from '@/lib/videoModels';
import { choiceOf, choose, useChoices } from '@/state/choices';
import { useLibrary } from '@/state/library';
import { changeSetup, MOVEMENT_RATE, setupOf, useMotion, type Movement } from '@/state/motion';

/** Copy a movement: a video shows it, a photo shows who performs it, and the new shot lands on the timeline. */
export default function Motion() {
  const { id, clip } = useLocalSearchParams<{ id: string; clip?: string }>();
  const insets = useSafeAreaInsets();
  const film = useFilm(id).data;
  const state = useSequence(id).data;
  const models = useVideoModels();
  const catalogue = useCatalogue().data;
  const start = useStartShot(id);
  const { movement, performer, words } = useMotion((s) => setupOf(s, id));
  const picture = useLibrary((s) => s.items.find((x) => x.id === performer)?.picture);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Kept for the film, so the next one starts with the same model.
  const pickKey = `motion:${id}`;
  const { model: modelChoice, resolution: resolutionChoice } = useChoices((s) => choiceOf(s, pickKey));
  // One id per sheet, so a second tap never pays for the same shot twice.
  const [requestId] = useState(() => Crypto.randomUUID());

  useEffect(() => {
    rescueMovement(id).catch((e: Error) => setError(e.message));
  }, [id]);

  // Shots made in this film can go to every model while OpenRouter still keeps a copy.
  const link = useQuery({
    queryKey: ['shot-link', movement?.media_id],
    queryFn: () => shotLink(id, movement!.media_id),
    enabled: movement?.kind === 'shot',
    staleTime: 5 * 60_000,
  });
  const hosted = movement?.kind === 'shot' ? (link.data ?? null) : null;

  const storage = useKeys((k) => k.storage !== null);

  const seconds = !movement ? 0 : movement.kind === 'shot' ? movement.seconds : toSeconds(movement.kept.end - movement.kept.start, MOVEMENT_RATE);
  const choices = motionModels(models.data?.models ?? [], { hosted: hosted !== null || storage, seconds });
  const model = choices.find((m) => m.id === modelChoice) ?? choices[0] ?? null;

  const canvas = state?.sequence.primary.length ? state.sequence.canvas : null;
  // A film with no story and no clips takes the movement's shape.
  const filmRatio = canvas?.aspect_ratio ?? (movement?.kind === 'video' && !film?.logline ? movement.ratio : film?.aspect_ratio) ?? '16:9';
  const ratio = model ? pickRatio(model, filmRatio) : null;
  const director = catalogue?.director_styles.find((d) => d.id === film?.director);
  const tier = catalogue?.tiers.find((t) => t.id === director?.tier);
  const resolution = model
    ? resolutionChoice && model.resolutions.includes(resolutionChoice)
      ? resolutionChoice
      : pickResolution(model, canvas?.resolution ?? tier?.resolution)
    : '720p';
  const length = model ? motionSeconds(model, seconds) : null;
  const audio = model?.audio_always ?? false;

  const entry = models.data?.entries.find((e) => e.id === model?.id);
  const cost = model && length && ratio ? shotPrice(entry, { seconds: length, resolution, ratio, audio, inputSeconds: seconds }) : null;

  const request: ShotRequest | null =
    model && length && ratio && movement && picture
      ? {
          id: requestId,
          prompt: motionPrompt(words),
          model: model.id,
          duration_s: length,
          aspect_ratio: ratio,
          resolution,
          audio,
          reference: pictureUri(picture),
          motion: hosted
            ? { url: hosted }
            : {
                media_id: movement.media_id,
                part:
                  movement.kind === 'video'
                    ? { start: toSeconds(movement.kept.start, MOVEMENT_RATE), end: toSeconds(movement.kept.end, MOVEMENT_RATE), ratio: movement.ratio }
                    : { start: 0, end: movement.seconds, ratio: filmRatio },
              },
          task: entry?.supported_tasks?.includes('generate') ? 'generate' : undefined,
          place: clip ? { mode: 'after', clip_id: clip } : { mode: 'append', clip_id: '' },
        }
      : null;

  const uploads = request?.motion && 'media_id' in request.motion && !takesInline(request.model);

  const bring = async (from: From) => {
    setError(null);
    setBusy(true);
    try {
      await bringMovement(id, from);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : 'That couldn’t be opened. Try another one.');
    } finally {
      setBusy(false);
    }
  };

  const submit = () => {
    if (!request) return;
    setError(null);
    start.mutate(request, { onSuccess: () => router.back(), onError: (e) => setError(e.message || 'Couldn’t start this shot.') });
  };

  const takes = (state?.sequence.primary ?? []).map(activeTake);
  const shots = [...new Set(takes.map((t) => t.media_id))]
    .map((media_id) => ({ media_id, seconds: state?.media?.[media_id]?.duration_s ?? 0 }))
    .filter((m) => m.seconds >= MOTION_MIN - 0.5 && m.seconds < MOTION_MAX + 0.5);

  const sideways = movement?.kind === 'video' && turned(movement.ratio) !== turned(filmRatio);

  return (
    <View style={styles.root}>
      <SheetHeader title="Copy a movement" subtitle="Film or choose a movement, then pick who performs it." />
      <ScrollView contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + space.xxl }]} keyboardShouldPersistTaps="handled">
        {movement ? (
          <MovementCard key={movement.media_id} film={id} movement={movement} />
        ) : busy ? (
          <View style={styles.waiting}>
            <ActivityIndicator color={color.accent} />
          </View>
        ) : (
          <View style={styles.sources}>
            <Source icon={Video} title="Film it" detail={`Up to ${MOTION_MAX} seconds`} onPress={() => void bring('camera')} />
            <Source icon={Images} title="Gallery" detail="Any video you have" onPress={() => void bring('gallery')} />
          </View>
        )}
        {!movement && shots.length ? (
          <Field label="Or a shot from this film" bare>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tiles}>
              {shots.map((s, i) => (
                <ShotTile key={s.media_id} number={i + 1} media={s.media_id} onPress={() => changeSetup(id, { movement: { kind: 'shot', ...s } })} />
              ))}
            </ScrollView>
          </Field>
        ) : null}

        {sideways ? (
          <Text variant="caption" style={{ color: color.warning }}>
            {turned(filmRatio) ? 'Your film is upright and this video is wide.' : 'Your film is wide and this video is upright.'} The movement copies best when
            both have the same shape.
          </Text>
        ) : null}

        <PerformerPicker film={id} label="Who performs it" onError={setError} />

        <Field label="Where it happens" aside="Optional">
          <TextInput
            value={words}
            onChangeText={(text) => changeSetup(id, { words: text })}
            multiline
            placeholder="A rooftop at dusk, wet concrete, city lights behind. Leave empty to keep the video’s own place."
            placeholderTextColor={color.textTertiary}
            selectionColor={color.accent}
            textAlignVertical="top"
            accessibilityLabel="Where it happens"
            style={styles.input}
          />
        </Field>

        {movement ? (
          models.isPending || (movement.kind === 'shot' && link.isPending) ? (
            <ActivityIndicator color={color.accent} />
          ) : models.isError ? (
            <Text variant="body" tone="secondary">
              Couldn’t load OpenRouter’s models. Check your connection.
            </Text>
          ) : model ? (
            <>
              <Field label="Model" bare>
                <ChoiceRow label="Model" options={choices.map((m) => ({ value: m.id, label: m.name }))} value={model.id} onChange={(v) => choose(pickKey, { model: v })} />
              </Field>
              <Field label="Resolution" bare>
                <ChoiceRow
                  label="Resolution"
                  options={sortResolutions(model.resolutions).map((r) => ({ value: r, label: r }))}
                  value={resolution}
                  onChange={(v) => choose(pickKey, { resolution: v })}
                />
              </Field>
              {!ratio ? (
                <Text variant="caption" style={{ color: color.warning }}>
                  This model can’t make {filmRatio} video. Choose another.
                </Text>
              ) : null}
            </>
          ) : (
            <Text variant="body" tone="secondary">
              No model on OpenRouter can copy a movement of this length right now.
            </Text>
          )
        ) : null}

        {error ? (
          <Text variant="caption" tone="danger" accessibilityRole="alert">
            {error}
          </Text>
        ) : null}

        <Button title="Make this shot" detail={cost != null ? usd(cost) : undefined} icon={Sparkles} loading={start.isPending} disabled={!request || busy} onPress={submit} />
        <Text variant="caption" tone="tertiary" style={styles.footnote}>
          {uploads ? 'Your video waits in your Cloudflare storage until the shot is done. ' : ''}Your video and photo go to the model through your OpenRouter account. Only use people who have agreed to it.
        </Text>
      </ScrollView>
    </View>
  );
}

/** True for a frame taller than it is wide. */
function turned(ratio: string) {
  const [w = 1, h = 1] = ratio.split(':').map(Number);
  return h > w;
}

function MovementCard({ film, movement }: { film: string; movement: Movement }) {
  const [at, setAt] = useState(0);
  const player = useVideoPlayer({ uri: mediaUri(movement.media_id) }, (p) => {
    p.muted = true;
    p.pause();
  });
  useEffect(() => {
    // Expo's player is moved by setting its time.
    // eslint-disable-next-line react-hooks/immutability
    player.currentTime = at;
  }, [player, at]);

  const frames = toFrames(movement.seconds, MOVEMENT_RATE);
  const min = Math.min(frames, toFrames(MOTION_MIN, MOVEMENT_RATE));
  const kept = movement.kind === 'video' ? movement.kept : null;
  const seconds = kept ? toSeconds(kept.end - kept.start, MOVEMENT_RATE) : movement.seconds;

  const trim = (next: Range, side: 'start' | 'end') => {
    if (movement.kind !== 'video') return;
    setAt(toSeconds(side === 'start' ? next.start : Math.max(next.start, next.end - 1), MOVEMENT_RATE));
    changeSetup(film, { movement: { ...movement, kept: next } });
  };

  return (
    <View style={styles.movement}>
      <View style={styles.preview}>
        <VideoView player={player} style={StyleSheet.absoluteFill} contentFit="contain" nativeControls={false} />
        <View style={styles.badge}>
          <Text variant="numeric">{seconds.toFixed(1)} s</Text>
        </View>
        <View style={styles.change}>
          <IconButton icon={X} label="Choose another movement" onPress={() => changeSetup(film, { movement: null })} />
        </View>
      </View>
      {kept ? (
        <TrimTrack
          mediaId={movement.media_id}
          seconds={movement.seconds}
          frames={frames}
          minFrames={min}
          maxFrames={toFrames(MOTION_MAX, MOVEMENT_RATE)}
          range={kept}
          onChange={trim}
        />
      ) : null}
    </View>
  );
}

function Source({ icon: Icon, title, detail, onPress }: { icon: typeof Video; title: string; detail: string; onPress: () => void }) {
  return (
    <ScalePressable accessibilityRole="button" accessibilityLabel={`${title}. ${detail}`} onPress={onPress} style={styles.source}>
      <View style={styles.sourceIcon}>
        <Icon size={24} strokeWidth={2} color={color.accent} />
      </View>
      <Text variant="headline">{title}</Text>
      <Text variant="caption" tone="secondary">
        {detail}
      </Text>
    </ScalePressable>
  );
}

function ShotTile({ number, media, onPress }: { number: number; media: string; onPress: () => void }) {
  const uri = useTile(media, 0);
  return (
    <ScalePressable accessibilityRole="button" accessibilityLabel={`Shot ${number}`} onPress={onPress} style={styles.shot}>
      {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} contentFit="cover" /> : <Film size={20} color={color.textTertiary} />}
    </ScalePressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg },
  body: { paddingHorizontal: gutter, gap: space.xl },
  sources: { flexDirection: 'row', gap: space.md },
  source: {
    flex: 1,
    padding: space.lg,
    gap: space.xs,
    borderRadius: radius.lg,
    backgroundColor: color.surface,
  },
  sourceIcon: {
    width: 48,
    height: 48,
    marginBottom: space.sm,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.accentSoft,
  },
  waiting: { height: 150, alignItems: 'center', justifyContent: 'center' },
  // The trim track brings its own side margin.
  movement: { marginHorizontal: -gutter, gap: space.lg },
  preview: { marginHorizontal: gutter, aspectRatio: 16 / 9, borderRadius: radius.lg, overflow: 'hidden', backgroundColor: color.surface },
  badge: {
    position: 'absolute',
    left: space.md,
    top: space.md,
    paddingHorizontal: space.sm,
    paddingVertical: space.xxs,
    borderRadius: radius.pill,
    backgroundColor: color.scrim,
  },
  change: { position: 'absolute', right: space.sm, top: space.sm },
  tiles: { gap: space.sm },
  shot: { width: 128, height: 72, borderRadius: radius.md, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: color.surfaceRaised },
  input: { minHeight: 64, color: color.text, fontFamily: font.regular, fontSize: 16, lineHeight: 22, padding: 0 },
  footnote: { textAlign: 'center' },
});
