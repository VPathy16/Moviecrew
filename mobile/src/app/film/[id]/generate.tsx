import { useQueryClient } from '@tanstack/react-query';
import * as Crypto from 'expo-crypto';
import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { ChevronDown, ChevronUp, Clapperboard, Paintbrush, X } from 'lucide-react-native';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Switch, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useCatalogue } from '@/api/queries';
import type { SequenceState } from '@/api/schema';
import { timelineKeys, useFilm, useFilmItems, useStartShot, useStory, useVideoModels } from '@/api/timeline';
import { Button } from '@/components/Button';
import { ChoiceRow } from '@/components/ChoiceRow';
import { Field } from '@/components/Field';
import { AddTile, LibraryTile } from '@/components/LibraryTile';
import { IconButton } from '@/components/IconButton';
import { SheetHeader } from '@/components/SheetHeader';
import { SheetOffers } from '@/components/SheetOffer';
import { ScalePressable } from '@/components/Pressable';
import { Text } from '@/components/Text';
import { color, font, gutter, radius, space } from '@/design/tokens';
import { updateFilm } from '@/local/films';
import type { ShotRequest } from '@/local/jobs';
import { addItem } from '@/local/library';
import { openRouterKey } from '@/local/keys';
import { asDataUrl, grabFrame, mediaUri, pictureUri, saveDataUrl } from '@/local/media';
import { capableModels, defaultDuration, defaultModel, durationsFor, orderModels, pickRatio, pickResolution, sortResolutions, type GenerateMode } from '@/lib/generate';
import { castItems, givenFrom, MAX_REFERENCES, named, nameOf, takesReferences, type Kind, type LibraryItem } from '@/lib/library';
import { dressed, neighbour, plannedShots, shotsInHand, startsFresh, storyParts, videoPrompt, type PlannedShot } from '@/lib/story';
import { choiceOf, choose, filmChoice, forgetChoice, shotChoice, useChoices } from '@/state/choices';
import { useDrafts } from '@/state/drafts';
import { useLibrary } from '@/state/library';
import { usd } from '@/lib/pricing';
import { activeTake, toSeconds } from '@/lib/timeline';
import { shotPrice } from '@/lib/videoModels';
import { sheetCast } from '@/api/shotPlan';
import { sheetLayout, sheetVideoPrompt, shotWords } from '@/lib/board';
import { drawPicture, PICTURE_USD } from '@/providers/openrouter';

type Mode = GenerateMode | 'again';
/** The picture a shot starts from: the clip's edge, the planned shot's still, or none. */
type Begin = 'edge' | 'still' | 'new';

const COPY: Record<Mode, { title: string; subtitle: string }> = {
  first: { title: 'Opening shot', subtitle: 'The first moment of your film.' },
  after: { title: 'Next shot', subtitle: 'Comes after this clip.' },
  before: { title: 'Shot before', subtitle: 'Ends on this clip’s first frame. Draw where it starts, then make it.' },
  again: { title: 'Try again', subtitle: 'Makes another take. You keep both and can switch between them.' },
};

const SHAPES = [
  { value: '16:9', label: 'Wide' },
  { value: '9:16', label: 'Upright' },
  { value: '1:1', label: 'Square' },
];

/** The studio's prompt for Extend before's starting picture (moviecrew/portal/film_enhance.py). */
const leadInPrompt = (prompt: string) =>
  `Draw the moment just before the reference image, as a single film still: ${prompt}\n` +
  'Keep the same characters, faces, costumes, setting, lighting, colour and camera framing as the reference image; ' +
  'only the action and positions differ, so a short video can move from this picture to the reference image.';

export default function Generate() {
  const { id, mode: rawMode, clip: clipId, shot: shotId } = useLocalSearchParams<{ id: string; mode: Mode; clip?: string; shot?: string }>();
  const mode: Mode = rawMode === 'before' || rawMode === 'after' || rawMode === 'again' ? rawMode : 'first';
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
  const [more, setMore] = useState(false);

  // The story's shot for this place: the one asked for, else the next one not made yet.
  const planned = plannedShots(story.data);
  const made = shotsInHand(state?.sequence.primary ?? [], items.data ?? []);
  const wanted = mode === 'again' ? clip?.story_shot : shotId;
  const next = wanted
    ? planned.find((p) => p.shot.id === wanted)
    : mode === 'first'
      ? planned.find((p) => !made.has(p.shot.id))
      : mode === 'again'
        ? null
        : neighbour(planned, clip?.story_shot, mode, made);
  const plan = ownWords ? null : (next ?? null);
  // The planned shot's storyboard sheet, else an older version's still.
  const sheet = plan?.shot.sheet;
  const still = sheet ?? plan?.shot.still;
  // A cut starts on its own picture; anything else carries on from the clip's edge.
  const begins: Begin[] = mode === 'before' ? ['edge'] : [...(mode === 'first' ? [] : ['edge' as const]), ...(still ? ['still' as const] : []), 'new'];
  const usual: Begin = still && (mode !== 'after' || startsFresh(planned, plan!.shot.id, clip?.story_shot)) ? 'still' : mode === 'first' || (mode === 'after' && plan && startsFresh(planned, plan.shot.id, clip?.story_shot)) ? 'new' : 'edge';

  // What the person types and picks is kept, even if they close the sheet: the words until the shot starts, the model for the whole film.
  const draftKey = `shot:${id}:${mode}:${clipId ?? ''}${plan ? `:${plan.shot.id}` : ''}`;
  const pickKey = plan ? shotChoice(plan.shot.id) : draftKey;
  const forFilm = useChoices((s) => choiceOf(s, filmChoice(id)));
  const forShot = useChoices((s) => choiceOf(s, pickKey));
  // Where a shot begins and who is in it depend on where it was opened from.
  const here = useChoices((s) => choiceOf(s, draftKey));
  const begin = here.begin && begins.includes(here.begin) ? here.begin : usual;
  const draft = useDrafts((d) => d.texts[draftKey]) ?? null;
  const setDraft = useDrafts((d) => d.set);
  const clearDraft = useDrafts((d) => d.clear);
  const setPrompt = (text: string) => setDraft(draftKey, text);
  const [error, setError] = useState<string | null>(null);
  // One id per sheet, so a second tap never pays for the same shot twice.
  const [requestId] = useState(() => Crypto.randomUUID());

  // The frame an extension joins on, grabbed from the clip on the phone.
  useEffect(() => {
    if (mode === 'first' || !clip || !state) return;
    const take = activeTake(clip);
    const frame = mode === 'after' ? Math.max(take.source_in, take.source_out - 1) : take.source_in;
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

  // Pictures go only with a shot that starts on a new one; a pinned frame already shows everyone.
  const cast = castItems(film.data?.cast, library);
  /** The library entries a planned shot shows. */
  const playingIn = (p: PlannedShot) => (story.data ? storyParts(story.data, p) : []).flatMap((x) => (x.inShot ? (cast.find((c) => c.ref === x.ref)?.item ?? []) : [])).filter((x) => x.picture);

  // Another take starts from the words and length the last one was made with.
  const last = mode === 'again' && clip ? items.data?.find((j) => j.id === activeTake(clip).media_id) : undefined;

  // The story's words come first; once the person types, theirs win.
  const suggested = (() => {
    if (story.isPending) return '';
    if (last?.prompt) return shotWords(last.prompt);
    if (plan && story.data) {
      const from = begin === 'new' ? { pictured: cast.filter((c) => c.item.picture && (here.cast ?? playingIn(plan).map((x) => x.id)).includes(c.item.id)).map((c) => c.ref) } : 'picture';
      return videoPrompt(dressed(story.data, givenFrom(film.data?.cast, library)), plan, film.data?.language ?? 'English', from);
    }
    return mode === 'first' && !ownWords ? (film.data?.logline ?? '') : '';
  })();
  const prompt = draft ?? suggested;

  const director = catalogue.data?.director_styles.find((d) => d.id === film.data?.director);
  const tier = catalogue.data?.tiers.find((t) => t.id === director?.tier);
  const tierModels = useMemo(() => catalogue.data?.tiers.map((t) => t.model), [catalogue.data]);
  const job: GenerateMode = begin === 'new' ? 'first' : mode === 'before' ? 'before' : 'after';

  const uncast = plan && story.data ? storyParts(story.data, plan).filter((p) => p.inShot && !cast.some((c) => c.ref === p.ref)) : [];
  const playing = (() => {
    if (plan) return playingIn(plan);
    return mode === 'first' && !ownWords ? cast.map((c) => c.item) : named(prompt, library);
  })().filter((x) => x.picture);
  const chosenIds = here.cast ?? [...new Set(playing.map((x) => x.id))].slice(0, MAX_REFERENCES);
  // Who the shot shows comes first in the row, then the rest of the film's cast, then the rest of the library.
  const offered = [...new Set([...playing, ...cast.map((c) => c.item), ...library])].filter((x) => x.picture);
  const chosen = job === 'first' ? offered.filter((x) => chosenIds.includes(x.id)) : [];
  // A part may have another name in this film than in the library.
  const partName = (item: LibraryItem) => {
    const ref = cast.find((c) => c.item.id === item.id)?.ref;
    return (story.data && storyParts(story.data).find((p) => p.ref === ref)?.name) || item.name.trim();
  };
  const toggleCast = (item: LibraryItem) => {
    if (chosenIds.includes(item.id)) choose(draftKey, { cast: chosenIds.filter((x) => x !== item.id) });
    else if (chosen.length < MAX_REFERENCES) choose(draftKey, { cast: [...chosenIds, item.id] });
  };
  const withPictures = chosen.length > 0;
  // A shot sent now would still go with the photo.
  const sheetComing = useLibrary((s) => chosen.some((x) => s.drawing[x.id]));
  const choices = useMemo(
    () => orderModels(capableModels(models.data?.models ?? [], job).filter((m) => !withPictures || takesReferences(m)), [tier?.model, ...(tierModels ?? [])]),
    [models.data, job, withPictures, tier?.model, tierModels],
  );
  const model = choices.find((m) => m.id === forFilm.model) ?? defaultModel(choices, tier?.model);
  const seconds = model ? (forShot.seconds !== undefined && durationsFor(model).includes(forShot.seconds) ? forShot.seconds : defaultDuration(model, last?.duration_s ?? plan?.shot.seconds)) : null;
  const audio = model ? model.audio_always || (model.audio && (forShot.audio ?? (tier?.audio || Boolean(plan?.shot.line)))) : false;

  const wantedRatio = state?.sequence.primary.length ? state.sequence.canvas.aspect_ratio : (film.data?.aspect_ratio ?? '16:9');
  /** Nothing has set the film's shape yet. */
  const bare = mode === 'first' && !film.data?.logline && !state?.sequence.primary.length;
  const ratio = model ? pickRatio(model, wantedRatio) : null;
  const resolutions = model ? sortResolutions(model.resolutions) : [];
  const resolution = model
    ? forFilm.resolution && model.resolutions.includes(forFilm.resolution)
      ? forFilm.resolution
      : pickResolution(model, state?.sequence.primary.length ? state.sequence.canvas.resolution : tier?.resolution)
    : '720p';

  const request: ShotRequest | null = (() => {
    if (!model || !seconds || !ratio || !prompt.trim()) return null;
    const common = { id: requestId, prompt: prompt.trim(), model: model.id, duration_s: seconds, aspect_ratio: ratio, resolution, audio, shot_id: plan?.shot.id, cast: chosen.map((x) => ({ uri: pictureUri(x.picture!), name: partName(x), kind: x.kind })) };
    if (mode !== 'first' && !clipId) return null;
    if (mode !== 'before') {
      const place: ShotRequest['place'] = mode === 'first' ? { mode: 'append', clip_id: '' } : { mode: mode === 'again' ? 'take' : 'after', clip_id: clipId! };
      if (begin === 'new') return { ...common, place };
      if (begin === 'still' && sheet) {
        if (!takesReferences(model)) return { ...common, sheet, opening: true, place };
        const faces = plan && story.data ? sheetCast(story.data, plan, cast) : [];
        return { ...common, sheet, cast: faces, prompt: sheetVideoPrompt(prompt.trim(), sheetLayout(plan?.shot.seconds ?? seconds, wantedRatio), seconds, faces), place };
      }
      const from = begin === 'still' ? pictureUri(still!) : edge;
      if (!from) return null;
      return { ...common, ...(model.frame_positions.includes('first_frame') ? { first_frame: from } : { reference: from }), place };
    }
    if (!lead || !edge) return null;
    return { ...common, first_frame: lead, last_frame: edge, place: { mode: 'before', clip_id: clipId! } };
  })();

  // Price before anything is paid, from OpenRouter's published rates.
  const entry = models.data?.entries.find((e) => e.id === model?.id);
  const price = request && model ? shotPrice(entry, { seconds: request.duration_s, resolution, ratio: request.aspect_ratio, audio }) : null;
  // A model that only starts on a frame gets the sheet's first panel drawn first, unless it already was.
  const cost = price != null && request?.opening && !plan?.shot.still ? price + PICTURE_USD : price;

  const openPart = (p: { ref: string; kind: Kind }) => router.push({ pathname: '/film/[id]/cast', params: { id, part: p.ref } });

  // The new person is in this shot as soon as they have a picture.
  const addPerson = () => {
    const { id: person } = addItem('person');
    choose(draftKey, { cast: [...chosenIds, person] });
    router.push({ pathname: '/library-item', params: { id: person } });
  };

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
        forgetChoice(draftKey);
        router.back();
      },
      onError: (e) => setError(e.message || 'Couldn’t start this shot.'),
    });
  };

  const noModels = models.data && !choices.length;
  const copy = mode === 'first' && plan && plan !== planned[0] ? { title: 'New shot', subtitle: 'It takes its place in the story when it’s done.' } : COPY[mode];
  const beginWords: Record<Begin, string> = { edge: mode === 'again' ? 'Same first frame' : 'Last frame', still: sheet ? 'Its storyboard' : 'Its picture', new: 'Only the words' };
  const starts = begin === 'still' ? pictureUri(still!) : edge;

  return (
    <View style={{ flex: 1 }}>
      <SheetHeader title={copy.title} subtitle={copy.subtitle} />
      <ScrollView contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + space.xxl }]} keyboardShouldPersistTaps="handled">
        {plan && mode !== 'again' ? (
          <View style={styles.plan}>
            <View style={{ flex: 1, gap: space.xxs }}>
              <Text variant="label" tone="accent">
                Scene {plan.sceneNumber}, shot {plan.number}
              </Text>
              <Text variant="bodyStrong">{plan.shot.summary}</Text>
            </View>
            <IconButton icon={X} variant="plain" label="Write my own shot instead" onPress={() => setOwnWords(true)} />
          </View>
        ) : null}

        {begins.length > 1 ? (
          <Field label="Begins on" bare>
            <ChoiceRow label="Begins on" options={begins.map((b) => ({ value: b, label: beginWords[b] }))} value={begin} onChange={(v) => choose(draftKey, { begin: v })} />
          </Field>
        ) : null}

        {begin !== 'new' ? (
          <View style={styles.frames}>
            {mode === 'before' ? <FrameCard label="Starts on" uri={lead} busy={drawing} placeholder="Not drawn yet" ratio={wantedRatio} /> : null}
            <FrameCard
              label={mode === 'before' ? 'Ends on' : begin === 'still' && sheet ? 'Follows this storyboard' : 'Starts on'}
              uri={starts}
              busy={!starts && !edgeError}
              placeholder={edgeError ?? ''}
              ratio={begin === 'still' && sheet ? sheetLayout(plan?.shot.seconds ?? 5, wantedRatio).ratio : wantedRatio}
              whole={begin === 'still' && Boolean(sheet)}
            />
          </View>
        ) : null}

        {bare ? (
          <Field label="Shape" bare>
            <ChoiceRow label="Shape" options={SHAPES} value={wantedRatio} onChange={(aspect_ratio) => void updateFilm(id, { aspect_ratio })} />
          </Field>
        ) : null}

        {job === 'first' ? (
          <Field label="Keep to these pictures" bare aside={chosen.length ? `${chosen.length} of ${MAX_REFERENCES}` : undefined}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.cast} keyboardShouldPersistTaps="handled">
              <AddTile label="Add a person" onPress={addPerson} />
              {uncast.map((p) => (
                <LibraryTile key={p.ref} kind={p.kind} name={p.name} item={null} hint="Add a picture" onPress={() => openPart(p)} />
              ))}
              {offered.map((x) => (
                <LibraryTile key={x.id} kind={x.kind} name={partName(x) || nameOf(x)} item={x} selected={chosenIds.includes(x.id)} disabled={!chosenIds.includes(x.id) && chosen.length >= MAX_REFERENCES} onPress={() => toggleCast(x)} />
              ))}
            </ScrollView>
            <SheetOffers items={chosen} style={story.data?.look} />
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
            <ScalePressable
              accessibilityRole="button"
              accessibilityLabel="Model, length and sound"
              accessibilityState={{ expanded: more }}
              onPress={() => setMore(!more)}
              style={styles.more}
            >
              <View style={{ flex: 1, gap: space.xxs }}>
                <Text variant="headline">{model.name}</Text>
                <Text variant="caption" tone="secondary">
                  {[seconds ? `${seconds} seconds` : '', resolution, audio ? 'with sound' : 'silent'].filter(Boolean).join(', ')}
                </Text>
              </View>
              {more ? <ChevronUp size={22} color={color.text} /> : <ChevronDown size={22} color={color.text} />}
            </ScalePressable>
            {more ? (
              <>
                <Field label="Model" bare>
                  <ChoiceRow label="Model" options={choices.map((m) => ({ value: m.id, label: m.name }))} value={model.id} onChange={(v) => {
                    choose(filmChoice(id), { model: v });
                  }} />
                </Field>
                {withPictures && tier && !takesReferences({ id: tier.model }) ? (
                  <Text variant="caption" tone="secondary">
                    Only models known to keep to pictures are listed. Unpick the pictures to use your director’s usual one.
                  </Text>
                ) : null}
                <Field label="Length" bare>
                  <ChoiceRow
                    label="Length"
                    options={durationsFor(model).map((d) => ({ value: d, label: `${d}s` }))}
                    value={seconds}
                    onChange={(v) => choose(pickKey, { seconds: v })}
                  />
                </Field>
                {resolutions.length > 1 ? (
                  <Field label="Resolution" bare>
                    <ChoiceRow label="Resolution" options={resolutions.map((r) => ({ value: r, label: r }))} value={resolution} onChange={(v) => choose(filmChoice(id), { resolution: v })} />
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
                    <Switch value={audio} onValueChange={(v) => choose(pickKey, { audio: v })} accessibilityLabel="Sound" trackColor={{ true: color.accent, false: color.surfacePressed }} />
                  </View>
                ) : null}
              </>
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
            detail={usd(PICTURE_USD)}
            icon={Paintbrush}
            variant="secondary"
            loading={drawing}
            disabled={!edge || !prompt.trim()}
            accessibilityHint="Draws one image, billed by the image service"
            onPress={() => void drawStart()}
          />
        ) : null}
        <Button
          title={mode === 'again' ? 'Make another take' : 'Make this shot'}
          detail={cost != null ? usd(cost) : undefined}
          icon={Clapperboard}
          loading={start.isPending}
          disabled={!request || sheetComing}
          onPress={submit}
        />
        <Text variant="caption" tone="tertiary" style={styles.footnote}>
          It lands on the timeline when it’s done, or when you next open the app.
        </Text>
      </ScrollView>
    </View>
  );
}

function FrameCard({ label, uri, busy, placeholder, ratio, whole }: { label: string; uri?: string | null; busy?: boolean; placeholder?: string; ratio: string; whole?: boolean }) {
  const [w = 16, h = 9] = ratio.split(':').map(Number);
  return (
    <View style={w < h ? styles.uprightCard : styles.frameCard}>
      <View style={[styles.frameImage, { aspectRatio: w / h }]}>
        {uri ? (
          <Image source={{ uri }} style={StyleSheet.absoluteFill} contentFit={whole ? 'contain' : 'cover'} transition={150} />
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
  uprightCard: { width: 130, gap: space.xs },
  more: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg, borderRadius: radius.lg, backgroundColor: color.surface },
  frameImage: {
    borderRadius: radius.md,
    overflow: 'hidden',
    backgroundColor: color.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  input: { minHeight: 96, color: color.text, fontFamily: font.regular, fontSize: 16, lineHeight: 22, padding: 0 },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  footnote: { textAlign: 'center' },
});
