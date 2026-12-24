import { useQueryClient } from '@tanstack/react-query';
import * as Crypto from 'expo-crypto';
import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { ArrowRight, Paintbrush, Sparkles, X } from 'lucide-react-native';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Switch, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useCatalogue } from '@/api/queries';
import type { SequenceState } from '@/api/schema';
import { timelineKeys, useFilm, useFilmItems, useStartShot, useStory, useVideoModels } from '@/api/timeline';
import { Button } from '@/components/Button';
import { ChoiceRow } from '@/components/ChoiceRow';
import { Field } from '@/components/Field';
import { LibraryTile } from '@/components/LibraryTile';
import { IconButton } from '@/components/IconButton';
import { SheetHeader } from '@/components/SheetHeader';
import { Text } from '@/components/Text';
import { color, font, gutter, radius, space } from '@/design/tokens';
import type { ShotRequest } from '@/local/jobs';
import { openRouterKey } from '@/local/keys';
import { asDataUrl, grabFrame, mediaUri, pictureUri, saveDataUrl } from '@/local/media';
import { capableModels, defaultDuration, defaultModel, durationsFor, orderModels, pickRatio, pickResolution, sortResolutions, type GenerateMode } from '@/lib/generate';
import { castItems, givenFrom, MAX_REFERENCES, named, nameOf, takesReferences, type Kind, type LibraryItem } from '@/lib/library';
import { dressed, neighbour, plannedShots, shotsInHand, startsFresh, storyParts, videoPrompt } from '@/lib/story';
import { useDrafts } from '@/state/drafts';
import { useLibrary } from '@/state/library';
import { usd } from '@/lib/pricing';
import { activeTake, toSeconds } from '@/lib/timeline';
import { shotPrice } from '@/lib/videoModels';
import { drawPicture } from '@/providers/openrouter';

const COPY: Record<GenerateMode, { title: string; subtitle: string }> = {
  first: { title: 'Opening shot', subtitle: 'Describe the first moment of your film. Edit the words before you generate.' },
  after: { title: 'Extend after', subtitle: 'Starts on this clip’s last frame and carries the story on.' },
  before: { title: 'Extend before', subtitle: 'Ends on this clip’s first frame. Draw where it starts, then generate.' },
};

/** The studio's prompt for Extend before's starting picture (moviecrew/portal/film_enhance.py). */
const leadInPrompt = (prompt: string) =>
  `Draw the moment just before the reference image, as a single film still: ${prompt}\n` +
  'Keep the same characters, faces, costumes, setting, lighting, colour and camera framing as the reference image; ' +
  'only the action and positions differ, so a short video can move from this picture to the reference image.';

export default function Generate() {
  const { id, mode: rawMode, clip: clipId, shot: shotId } = useLocalSearchParams<{ id: string; mode: GenerateMode; clip?: string; shot?: string }>();
  const mode: GenerateMode = rawMode === 'before' || rawMode === 'after' ? rawMode : 'first';
  const insets = useSafeAreaInsets();
  const client = useQueryClient();
  const film = useFilm(id);
  const models = useVideoModels();
  const catalogue = useCatalogue();
  const start = useStartShot(id);
  const story = useStory(id);
  const items = useFilmItems(id);
  const library = useLibrary((s) => s.items);

  const state = client.getQueryData<SequenceState>(timelineKeys.sequence(id));
  const clip = state?.sequence.primary.find((c) => c.id === clipId);

  const [edge, setEdge] = useState<string | null>(null);
  const [edgeError, setEdgeError] = useState<string | null>(null);
  const [lead, setLead] = useState<string | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [ownWords, setOwnWords] = useState(false);
  const [freshChoice, setFresh] = useState<boolean | null>(null);

  // The story's shot for this place: the one asked for, else the next one not made yet.
  const planned = plannedShots(story.data);
  const made = shotsInHand(state?.sequence.primary ?? [], items.data ?? []);
  const next = shotId
    ? planned.find((p) => p.shot.id === shotId)
    : mode === 'first'
      ? planned.find((p) => !made.has(p.shot.id))
      : neighbour(planned, clip?.story_shot, mode, made);
  const plan = ownWords ? null : (next ?? null);
  // A cut starts on a new picture; anything else carries on from the clip's last frame.
  const fresh = mode === 'after' && (freshChoice ?? (plan ? startsFresh(planned, plan.shot.id, clip?.story_shot) : false));

  // What the person types is kept until the shot starts, even if they close the sheet.
  const draftKey = `shot:${id}:${mode}:${clipId ?? ''}${plan ? `:${plan.shot.id}` : ''}`;
  const draft = useDrafts((d) => d.texts[draftKey]) ?? null;
  const setDraft = useDrafts((d) => d.set);
  const clearDraft = useDrafts((d) => d.clear);
  const setPrompt = (text: string) => setDraft(draftKey, text);
  const [castChoice, setCastChoice] = useState<string[] | null>(null);
  const [resolutionChoice, setResolution] = useState<string | null>(null);
  const [modelId, setModelId] = useState<string | null>(null);
  const [secondsChoice, setSeconds] = useState<number | null>(null);
  const [audioChoice, setAudio] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  // One id per sheet, so a second tap never pays for the same shot twice.
  const [requestId] = useState(() => Crypto.randomUUID());

  // The frame an extension joins on, grabbed from the clip on the phone.
  useEffect(() => {
    if (mode === 'first' || !clip || !state) return;
    const take = activeTake(clip);
    const frame = mode === 'after' ? take.source_out - 1 : take.source_in;
    let alive = true;
    grabFrame(mediaUri(take.media_id), toSeconds(frame, state.sequence.rate))
      .then((uri) => alive && setEdge(uri))
      .catch(() => alive && setEdgeError('Couldn’t read this clip’s frame.'));
    return () => {
      alive = false;
    };
    // The frame is grabbed once per sheet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The story's words come first; once the person types, theirs win.
  const suggested = (() => {
    if (story.isPending) return '';
    if (plan && story.data) return videoPrompt(dressed(story.data, givenFrom(film.data?.cast, library)), plan, film.data?.language ?? 'English');
    return mode === 'first' && !ownWords ? (film.data?.logline ?? '') : '';
  })();
  const prompt = draft ?? suggested;

  const director = catalogue.data?.director_styles.find((d) => d.id === film.data?.director);
  const tier = catalogue.data?.tiers.find((t) => t.id === director?.tier);
  const tierModels = useMemo(() => catalogue.data?.tiers.map((t) => t.model), [catalogue.data]);
  const job = fresh ? 'first' : mode;

  // Pictures go only with a shot that starts on a new one; a pinned frame already shows everyone.
  const cast = castItems(film.data?.cast, library);
  const uncast = plan && story.data ? storyParts(story.data, plan).filter((p) => p.inShot && !cast.some((c) => c.ref === p.ref)) : [];
  const playing = (() => {
    if (plan && story.data) return storyParts(story.data, plan).flatMap((p) => (p.inShot ? (cast.find((c) => c.ref === p.ref)?.item ?? []) : []));
    return mode === 'first' && !ownWords ? cast.map((c) => c.item) : named(prompt, library);
  })().filter((x) => x.picture);
  const chosenIds = castChoice ?? [...new Set(playing.map((x) => x.id))].slice(0, MAX_REFERENCES);
  // Who the shot shows comes first in the row, then the rest of the film's cast, then the rest of the library.
  const offered = [...new Set([...playing, ...cast.map((c) => c.item), ...library])].filter((x) => x.picture);
  const chosen = job === 'first' ? offered.filter((x) => chosenIds.includes(x.id)) : [];
  // A part may have another name in this film than in the library.
  const partName = (item: LibraryItem) => {
    const ref = cast.find((c) => c.item.id === item.id)?.ref;
    return (story.data && storyParts(story.data).find((p) => p.ref === ref)?.name) || item.name.trim();
  };
  const toggleCast = (item: LibraryItem) => {
    if (chosenIds.includes(item.id)) setCastChoice(chosenIds.filter((x) => x !== item.id));
    else if (chosen.length < MAX_REFERENCES) setCastChoice([...chosenIds, item.id]);
    setSeconds(null);
  };
  const withPictures = chosen.length > 0;
  const choices = useMemo(
    () => orderModels(capableModels(models.data?.models ?? [], job).filter((m) => !withPictures || takesReferences(m)), [tier?.model, ...(tierModels ?? [])]),
    [models.data, job, withPictures, tier?.model, tierModels],
  );
  const model = choices.find((m) => m.id === modelId) ?? defaultModel(choices, tier?.model);
  const seconds = model ? (secondsChoice !== null && durationsFor(model).includes(secondsChoice) ? secondsChoice : defaultDuration(model, plan?.shot.seconds)) : null;
  const audio = model ? model.audio_always || (model.audio && (audioChoice ?? (tier?.audio || Boolean(plan?.shot.line)))) : false;

  const wantedRatio = state?.sequence.primary.length ? state.sequence.canvas.aspect_ratio : (film.data?.aspect_ratio ?? '16:9');
  const ratio = model ? pickRatio(model, wantedRatio) : null;
  const resolutions = model ? sortResolutions(model.resolutions) : [];
  const resolution = model
    ? resolutionChoice && model.resolutions.includes(resolutionChoice)
      ? resolutionChoice
      : pickResolution(model, state?.sequence.primary.length ? state.sequence.canvas.resolution : tier?.resolution)
    : '720p';

  const request: ShotRequest | null = (() => {
    if (!model || !seconds || !ratio || !prompt.trim()) return null;
    const common = { id: requestId, prompt: prompt.trim(), model: model.id, duration_s: seconds, aspect_ratio: ratio, resolution, audio, shot_id: plan?.shot.id, cast: chosen.map((x) => ({ uri: pictureUri(x.picture!), name: partName(x), kind: x.kind })) };
    if (mode === 'first') return { ...common, place: { mode: 'append', clip_id: '' } };
    if (!clipId) return null;
    if (fresh) return { ...common, place: { mode: 'after', clip_id: clipId } };
    if (!edge) return null;
    if (mode === 'after') {
      const pinned = model.frame_positions.includes('first_frame');
      return { ...common, ...(pinned ? { first_frame: edge } : { reference: edge }), place: { mode: 'after', clip_id: clipId } };
    }
    if (!lead) return null;
    return { ...common, first_frame: lead, last_frame: edge, place: { mode: 'before', clip_id: clipId } };
  })();

  // Price before anything is paid, from OpenRouter's published rates.
  const entry = models.data?.entries.find((e) => e.id === model?.id);
  const cost = request && model ? shotPrice(entry, { seconds: request.duration_s, resolution, ratio: request.aspect_ratio, audio }) : null;

  const openPart = (p: { ref: string; kind: Kind }) => router.push({ pathname: '/film/[id]/cast', params: { id, part: p.ref } });

  const drawStart = async () => {
    if (!edge || !prompt.trim()) return;
    setDrawing(true);
    setError(null);
    try {
      const picture = await drawPicture(openRouterKey(), leadInPrompt(prompt.trim()), [await asDataUrl(edge)], wantedRatio);
      setLead(await saveDataUrl(`lead-${requestId}`, picture));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t draw the starting picture.');
    } finally {
      setDrawing(false);
    }
  };

  const submit = () => {
    if (!request) return;
    setError(null);
    start.mutate(request, {
      onSuccess: () => {
        clearDraft(draftKey);
        router.back();
      },
      onError: (e) => setError(e.message || 'Couldn’t start this shot.'),
    });
  };

  const price = cost != null ? ` · ${usd(cost)}` : '';
  const noModels = models.data && !choices.length;
  const copy = mode === 'after' && fresh ? { title: 'Next shot', subtitle: 'Cuts to a new picture after this clip.' } : mode === 'first' && plan && plan !== planned[0] ? { title: 'New shot', subtitle: 'Edit the words before you generate.' } : COPY[mode];

  return (
    <View style={{ flex: 1 }}>
      <SheetHeader title={copy.title} subtitle={copy.subtitle} />
      <ScrollView contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + space.xxl }]} keyboardShouldPersistTaps="handled">
        {plan ? (
          <View style={styles.plan}>
            <View style={{ flex: 1, gap: space.xxs }}>
              <Text variant="label" tone="accent" caps>
                Scene {plan.sceneNumber} · Shot {plan.number}
              </Text>
              <Text variant="bodyStrong">{plan.shot.summary}</Text>
            </View>
            <IconButton icon={X} variant="plain" label="Write my own shot instead" onPress={() => setOwnWords(true)} />
          </View>
        ) : null}

        {mode === 'after' ? (
          <Field label="Begins on">
            <ChoiceRow
              label="Begins on"
              options={[
                { value: 'last', label: 'Last frame' },
                { value: 'new', label: 'New picture' },
              ]}
              value={fresh ? 'new' : 'last'}
              onChange={(v) => setFresh(v === 'new')}
            />
          </Field>
        ) : null}

        {mode !== 'first' && !fresh ? (
          <View style={styles.frames}>
            {mode === 'before' ? (
              <FrameCard label="Starts on" uri={lead} busy={drawing} placeholder="Not drawn yet" />
            ) : null}
            <FrameCard
              label={mode === 'after' ? 'Starts on' : 'Ends on'}
              uri={edge}
              busy={!edge && !edgeError}
              placeholder={edgeError ?? ''}
            />
            {mode === 'after' ? <FrameCard label="Then" placeholder="Your new shot" /> : null}
          </View>
        ) : null}

        {job === 'first' && (offered.length || uncast.length) ? (
          <Field label="Keep to these pictures" aside={chosen.length ? `${chosen.length} of ${MAX_REFERENCES}` : undefined}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.cast} keyboardShouldPersistTaps="handled">
              {uncast.map((p) => (
                <LibraryTile key={p.ref} kind={p.kind} name={p.name} item={null} hint="Add a picture" onPress={() => openPart(p)} />
              ))}
              {offered.map((x) => (
                <LibraryTile key={x.id} kind={x.kind} name={partName(x) || nameOf(x)} item={x} selected={chosenIds.includes(x.id)} disabled={!chosenIds.includes(x.id) && chosen.length >= MAX_REFERENCES} onPress={() => toggleCast(x)} />
              ))}
            </ScrollView>
          </Field>
        ) : null}

        <Field label="What happens">
          <TextInput
            value={prompt}
            onChangeText={setPrompt}
            multiline
            placeholder="Describe the shot: who, where, what moves, how the camera moves."
            placeholderTextColor={color.textTertiary}
            selectionColor={color.accent}
            textAlignVertical="top"
            accessibilityLabel="Shot description"
            style={styles.input}
          />
        </Field>

        {noModels ? (
          <Text variant="body" tone="secondary">
            No video model on OpenRouter can make this kind of shot right now.
          </Text>
        ) : models.isError ? (
          <Text variant="body" tone="secondary">
            Couldn’t load OpenRouter’s models. Check your connection.
          </Text>
        ) : model ? (
          <>
            <Field label="Model">
              <ChoiceRow label="Model" options={choices.map((m) => ({ value: m.id, label: m.name }))} value={model.id} onChange={(v) => {
                setModelId(v);
                setSeconds(null);
              }} />
            </Field>
            {withPictures && tier && !takesReferences({ id: tier.model }) ? (
              <Text variant="caption" tone="secondary">
                Only models known to keep to pictures are listed. Unpick the pictures to use your director’s usual one.
              </Text>
            ) : null}
            <Field label="Length">
              <ChoiceRow
                label="Length"
                options={durationsFor(model).map((d) => ({ value: d, label: `${d}s` }))}
                value={seconds}
                onChange={setSeconds}
              />
            </Field>
            {resolutions.length > 1 ? (
              <Field label="Resolution">
                <ChoiceRow label="Resolution" options={resolutions.map((r) => ({ value: r, label: r }))} value={resolution} onChange={setResolution} />
              </Field>
            ) : null}
            {model.audio && !model.audio_always ? (
              <View style={styles.switchRow}>
                <View style={{ flex: 1 }}>
                  <Text variant="bodyStrong">Sound</Text>
                  <Text variant="caption" tone="secondary">
                    Voices and ambience made with the picture
                  </Text>
                </View>
                <Switch value={audio} onValueChange={setAudio} accessibilityLabel="Sound" trackColor={{ true: color.accent, false: color.surfacePressed }} />
              </View>
            ) : null}
            {!ratio ? (
              <Text variant="caption" style={{ color: color.warning }}>
                This model can’t make {wantedRatio} video. Choose another.
              </Text>
            ) : null}
          </>
        ) : (
          <ActivityIndicator color={color.accent} />
        )}

        {error ? (
          <Text variant="caption" style={{ color: color.danger }} accessibilityRole="alert">
            {error}
          </Text>
        ) : null}

        {mode === 'before' && !lead ? (
          <Button
            title="Draw the starting picture"
            icon={Paintbrush}
            variant="secondary"
            loading={drawing}
            disabled={!edge || !prompt.trim()}
            accessibilityHint="Draws one image, billed by the image service"
            onPress={() => void drawStart()}
          />
        ) : null}
        <Button
          title={`Generate${price}`}
          icon={Sparkles}
          trailingIcon={mode === 'first' ? undefined : ArrowRight}
          loading={start.isPending}
          disabled={!request}
          onPress={submit}
        />
        <Text variant="caption" tone="tertiary" style={styles.footnote}>
          It lands on the timeline when it’s ready, even if you close the app.
        </Text>
      </ScrollView>
    </View>
  );
}

function FrameCard({ label, uri, busy, placeholder }: { label: string; uri?: string | null; busy?: boolean; placeholder?: string }) {
  return (
    <View style={styles.frameCard}>
      <View style={styles.frameImage}>
        {uri ? (
          <Image source={{ uri }} style={StyleSheet.absoluteFill} contentFit="cover" transition={150} />
        ) : busy ? (
          <ActivityIndicator color={color.accent} />
        ) : (
          <Text variant="caption" tone="tertiary" style={{ textAlign: 'center', padding: space.sm }}>
            {placeholder}
          </Text>
        )}
      </View>
      <Text variant="caption" tone="secondary">
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: gutter, gap: space.xl },
  plan: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    padding: space.lg,
    borderRadius: radius.lg,
    backgroundColor: color.accentSoft,
  },
  cast: { gap: space.md },
  frames: { flexDirection: 'row', gap: space.md },
  frameCard: { flex: 1, gap: space.xs },
  frameImage: {
    aspectRatio: 16 / 9,
    borderRadius: radius.md,
    overflow: 'hidden',
    backgroundColor: color.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairline,
    alignItems: 'center',
    justifyContent: 'center',
  },
  input: { minHeight: 96, color: color.text, fontFamily: font.regular, fontSize: 16, lineHeight: 22, padding: 0 },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  footnote: { textAlign: 'center' },
});
