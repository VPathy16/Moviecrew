import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as Crypto from 'expo-crypto';
import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { ArrowRight, Paintbrush, Sparkles } from 'lucide-react-native';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Switch, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ApiError, mediaSource } from '@/api/client';
import { useCatalogue } from '@/api/queries';
import type { Boundary, SequenceState } from '@/api/schema';
import {
  boundary as fetchBoundary,
  drawLeadIn,
  estimateVideo,
  timelineKeys,
  useProject,
  useStartVideo,
  useVideoModels,
  type VideoBody,
} from '@/api/timeline';
import { Button } from '@/components/Button';
import { ChoiceRow } from '@/components/ChoiceRow';
import { Field } from '@/components/Field';
import { SheetHeader } from '@/components/SheetHeader';
import { Text } from '@/components/Text';
import { color, font, gutter, radius, space } from '@/design/tokens';
import {
  capableModels,
  defaultDuration,
  defaultModel,
  durationsFor,
  pickRatio,
  pickResolution,
  type GenerateMode,
} from '@/lib/generate';
import { usd } from '@/lib/pricing';
import { plannedShots, span } from '@/lib/timeline';
import { useDebounced } from '@/lib/useDebounced';

const COPY: Record<GenerateMode, { title: string; subtitle: string }> = {
  first: { title: 'Opening shot', subtitle: 'Made from the plan’s first shot. Edit the words before you generate.' },
  after: { title: 'Extend after', subtitle: 'Starts on this clip’s last frame and carries the story on.' },
  before: { title: 'Extend before', subtitle: 'Ends on this clip’s first frame. Draw where it starts, then generate.' },
};

type Drawn = { frame_id: string; shot_id: string; image_url: string };

export default function Generate() {
  const { id, mode: rawMode, clip: clipId } = useLocalSearchParams<{ id: string; mode: GenerateMode; clip?: string }>();
  const mode: GenerateMode = rawMode === 'before' || rawMode === 'after' ? rawMode : 'first';
  const insets = useSafeAreaInsets();
  const client = useQueryClient();
  const project = useProject(id);
  const models = useVideoModels(id);
  const catalogue = useCatalogue();
  const start = useStartVideo(id);

  const state = client.getQueryData<SequenceState>(timelineKeys.sequence(id));
  const clip = state?.sequence.primary.find((c) => c.id === clipId);

  const [edge, setEdge] = useState<Boundary | null>(null);
  const [edgeError, setEdgeError] = useState<string | null>(null);
  const [lead, setLead] = useState<Drawn | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [draft, setPrompt] = useState<string | null>(null);
  const [modelId, setModelId] = useState<string | null>(null);
  const [secondsChoice, setSeconds] = useState<number | null>(null);
  const [audioChoice, setAudio] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  // One id per sheet, so a retried tap never pays for the same shot twice.
  const [requestId] = useState(() => Crypto.randomUUID());

  // The frame an extension joins on, and the planned prompt next to it.
  useEffect(() => {
    if (mode === 'first' || !clip || !state) return;
    let alive = true;
    fetchBoundary(id, { ...span(clip, state.sequence.rate), direction: mode })
      .then((b) => {
        if (!alive) return;
        setEdge(b);
      })
      .catch((e) => alive && setEdgeError(e instanceof ApiError ? e.message : 'Couldn’t read this clip’s frame.'));
    return () => {
      alive = false;
    };
    // The boundary is read once per sheet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const firstShot = project.data ? plannedShots(project.data)[0] : undefined;
  // The planned words come first; once the person types, theirs win.
  const prompt = draft ?? (mode === 'first' ? firstShot?.prompt : edge?.suggested_prompt) ?? '';

  const choices = useMemo(() => capableModels(models.data?.models ?? [], mode), [models.data, mode]);
  const brief = project.data?.creative_brief;
  const model = choices.find((m) => m.id === modelId) ?? defaultModel(choices, brief?.video_model);

  const seconds = model ? (secondsChoice !== null && durationsFor(model).includes(secondsChoice) ? secondsChoice : defaultDuration(model)) : null;
  const audio = audioChoice ?? model?.audio_always ?? false;

  const formatId = (brief?.catalogue as { format?: string } | undefined)?.format;
  const wantedRatio = state?.sequence.primary.length
    ? state.sequence.canvas.aspect_ratio
    : (catalogue.data?.formats.find((f) => f.id === formatId)?.aspect_ratio ?? '16:9');
  const ratio = model ? pickRatio(model, wantedRatio) : null;

  const body: VideoBody | null = useMemo(() => {
    if (!model || !seconds || !ratio || !prompt.trim()) return null;
    const common = {
      request_id: requestId,
      prompt: prompt.trim(),
      model: model.id,
      duration_s: seconds,
      aspect_ratio: ratio,
      resolution: pickResolution(model, brief?.video_resolution),
      audio: model.audio_always || (model.audio && audio),
    };
    if (mode === 'first') {
      if (!firstShot) return null;
      return { ...common, shot_id: firstShot.id, reference_mode: 'text', frame_id: '', place: { mode: 'append', clip_id: '' } };
    }
    if (!edge || !clipId) return null;
    if (mode === 'after') {
      return {
        ...common,
        shot_id: edge.shot_id,
        reference_mode: 'shot',
        frame_id: edge.frame_id,
        anchor_position: 'first_frame',
        place: { mode: 'after', clip_id: clipId },
      };
    }
    if (!lead) return null;
    return {
      ...common,
      shot_id: lead.shot_id,
      reference_mode: 'shot',
      frame_id: lead.frame_id,
      end_frame_id: edge.frame_id,
      place: { mode: 'before', clip_id: clipId },
    };
  }, [audio, brief?.video_resolution, clipId, edge, firstShot, lead, mode, model, prompt, ratio, requestId, seconds]);

  // Price before anything is paid: re-estimated once the settings settle.
  const settled = useDebounced(body, 350);
  const estimate = useQuery({
    queryKey: ['estimate', id, settled],
    queryFn: ({ signal }) => estimateVideo(id, settled!, signal),
    enabled: settled !== null,
    staleTime: 60_000,
    retry: false,
  });
  const pricing = body !== settled || estimate.isFetching;
  const cost = body && !pricing ? (estimate.data?.cost ?? null) : null;

  const drawStart = () => {
    if (!edge || !prompt.trim()) return;
    setDrawing(true);
    setError(null);
    drawLeadIn(id, { boundary_id: edge.frame_id, prompt: prompt.trim() })
      .then((d) => setLead(d))
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Couldn’t draw the starting picture.'))
      .finally(() => setDrawing(false));
  };

  const submit = () => {
    if (!body) return;
    setError(null);
    start.mutate(body, {
      onSuccess: () => router.back(),
      onError: (e) => setError(e instanceof ApiError ? e.message : 'Couldn’t start this shot.'),
    });
  };

  const price = cost != null ? ` · ${usd(cost)}` : '';
  const noModels = models.data && !choices.length;
  const copy = COPY[mode];

  return (
    <View style={{ flex: 1 }}>
      <SheetHeader title={copy.title} subtitle={copy.subtitle} />
      <ScrollView contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + space.xxl }]} keyboardShouldPersistTaps="handled">
        {mode !== 'first' ? (
          <View style={styles.frames}>
            {mode === 'before' ? (
              <FrameCard label="Starts on" path={lead?.image_url} busy={drawing} placeholder="Not drawn yet" />
            ) : null}
            <FrameCard
              label={mode === 'after' ? 'Starts on' : 'Ends on'}
              path={edge?.image_url}
              busy={!edge && !edgeError}
              placeholder={edgeError ?? ''}
            />
            {mode === 'after' ? <FrameCard label="Then" placeholder="Your new shot" /> : null}
          </View>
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
            {models.data?.offline
              ? 'Connect a video provider in the studio’s Settings to generate shots.'
              : 'No connected video model can make this kind of shot.'}
          </Text>
        ) : model ? (
          <>
            <Field label="Model">
              <ChoiceRow label="Model" options={choices.map((m) => ({ value: m.id, label: m.name }))} value={model.id} onChange={(v) => {
                setModelId(v);
                setSeconds(null);
              }} />
            </Field>
            <Field label="Length">
              <ChoiceRow
                label="Length"
                options={durationsFor(model).map((d) => ({ value: d, label: `${d}s` }))}
                value={seconds}
                onChange={setSeconds}
              />
            </Field>
            {model.audio && !model.audio_always ? (
              <View style={styles.switchRow}>
                <View style={{ flex: 1 }}>
                  <Text variant="bodyStrong">Sound</Text>
                  <Text variant="caption" tone="secondary">
                    Voices and ambience made with the picture
                  </Text>
                </View>
                <Switch value={audio} onValueChange={setAudio} trackColor={{ true: color.accent, false: color.surfacePressed }} />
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
            onPress={drawStart}
          />
        ) : null}
        <Button
          title={`Generate${price}`}
          icon={Sparkles}
          trailingIcon={mode === 'first' ? undefined : ArrowRight}
          loading={start.isPending}
          disabled={!body || pricing}
          onPress={submit}
        />
        <Text variant="caption" tone="tertiary" style={styles.footnote}>
          It lands on the timeline when it’s ready, even if you close the app.
        </Text>
      </ScrollView>
    </View>
  );
}

function FrameCard({ label, path, busy, placeholder }: { label: string; path?: string; busy?: boolean; placeholder?: string }) {
  return (
    <View style={styles.frameCard}>
      <View style={styles.frameImage}>
        {path ? (
          <Image source={mediaSource(path)} style={StyleSheet.absoluteFill} contentFit="cover" transition={150} />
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
