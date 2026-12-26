import { useQuery } from '@tanstack/react-query';
import * as Crypto from 'expo-crypto';
import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { Sparkles } from 'lucide-react-native';
import { useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useSequence, useStartShot, useVideoModels } from '@/api/timeline';
import { Button } from '@/components/Button';
import { ChoiceRow } from '@/components/ChoiceRow';
import { Field } from '@/components/Field';
import { PerformerPicker } from '@/components/PerformerPicker';
import { SheetHeader } from '@/components/SheetHeader';
import { Text } from '@/components/Text';
import { color, font, gutter, radius, space } from '@/design/tokens';
import type { ShotRequest } from '@/local/jobs';
import { useKeys } from '@/local/keys';
import { pictureUri } from '@/local/media';
import { shotLink } from '@/local/motion';
import { isOwnVideo } from '@/local/ownVideo';
import { useTile } from '@/local/useTile';
import { pickResolution, sortResolutions } from '@/lib/generate';
import { MOTION_MAX, MOTION_MIN, swapModels, swapPrompt, takesInline } from '@/lib/motion';
import { usd } from '@/lib/pricing';
import { activeTake, toSeconds } from '@/lib/timeline';
import { shotPrice } from '@/lib/videoModels';
import { useDrafts } from '@/state/drafts';
import { choiceOf, choose, useChoices } from '@/state/choices';
import { useLibrary } from '@/state/library';
import { setupOf, useMotion } from '@/state/motion';

/** Put someone else in a shot. The result is a new take of the same clip, so the old one is a tap away. */
export default function Swap() {
  const { id, clip: clipId } = useLocalSearchParams<{ id: string; clip: string }>();
  const insets = useSafeAreaInsets();
  const state = useSequence(id).data;
  const models = useVideoModels();
  const start = useStartShot(id);
  const performer = useMotion((s) => setupOf(s, id).performer);
  const picture = useLibrary((s) => s.items.find((x) => x.id === performer)?.picture);

  const draftKey = `swap:${id}:${clipId}`;
  const who = useDrafts((d) => d.texts[draftKey]) ?? '';
  const setDraft = useDrafts((d) => d.set);

  // Kept for the film, so the next one starts with the same model.
  const pickKey = `swap:${id}`;
  const { model: modelChoice, resolution: resolutionChoice } = useChoices((s) => choiceOf(s, pickKey));
  const [error, setError] = useState<string | null>(null);
  // One id per sheet, so a second tap never pays for the same shot twice.
  const [requestId] = useState(() => Crypto.randomUUID());

  const clip = state?.sequence.primary.find((c) => c.id === clipId);
  const take = clip ? activeTake(clip) : null;
  const media = take?.media_id ?? null;
  const rate = state?.sequence.rate ?? { num: 24, den: 1 };
  // A generated shot goes whole. Of the person's own video only the part on the timeline does.
  const own = media !== null && isOwnVideo(media);
  const part = take && own ? { start: toSeconds(take.source_in, rate), end: toSeconds(take.source_out, rate) } : null;
  const seconds = part ? part.end - part.start : (media && state?.media?.[media]?.duration_s) || 0;
  const still = useTile(media, part ? Math.floor(part.start) : 0);
  const link = useQuery({ queryKey: ['shot-link', media], queryFn: () => shotLink(id, media!), enabled: media !== null && !own, staleTime: 5 * 60_000 });

  const storage = useKeys((k) => k.storage !== null);

  const ratio = state?.sequence.canvas.aspect_ratio ?? '16:9';
  const hosted = Boolean(link.data) || storage;
  const choices = swapModels(models.data?.models ?? [], { hosted, ratio });
  const model = choices.find((m) => m.id === modelChoice) ?? choices[0] ?? null;
  const resolution = model
    ? resolutionChoice && model.resolutions.includes(resolutionChoice)
      ? resolutionChoice
      : pickResolution(model, state?.sequence.canvas.resolution)
    : '720p';
  const entry = models.data?.entries.find((e) => e.id === model?.id);
  const cost = model && seconds ? shotPrice(entry, { seconds, resolution, ratio, audio: false, inputSeconds: seconds }) : null;

  // Half a second of slack, since a length is rounded to whole seconds.
  const fits = seconds >= MOTION_MIN - 0.5 && seconds < MOTION_MAX + 0.5;
  // Sent inside the request, or cut from their own video, a shot is made ready on the phone first.
  const cut = part ?? (model && takesInline(model.id) ? { start: 0, end: seconds } : null);

  const request: ShotRequest | null =
    model && picture && media && fits
      ? {
          id: requestId,
          prompt: swapPrompt(who),
          model: model.id,
          duration_s: Math.round(seconds),
          aspect_ratio: ratio,
          resolution,
          audio: model.audio,
          reference: pictureUri(picture),
          motion: link.data && !takesInline(model.id) ? { url: link.data } : { media_id: media, part: cut && { ...cut, ratio, edit: true } },
          task: 'edit',
          place: { mode: 'take', clip_id: clipId, ...(part ? { whole: true } : {}) },
        }
      : null;

  const submit = () => {
    if (!request) return;
    setError(null);
    start.mutate(request, { onSuccess: () => router.back(), onError: (e) => setError(e.message || 'Couldn’t start this shot.') });
  };

  return (
    <View style={styles.root}>
      <SheetHeader title="Replace the person" subtitle="The shot stays the same. Only who is in it changes." />
      <ScrollView contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + space.xxl }]} keyboardShouldPersistTaps="handled">
        <View style={styles.preview}>{still ? <Image source={{ uri: still }} style={StyleSheet.absoluteFill} contentFit="contain" /> : null}</View>

        {(link.isPending && !own) || models.isPending ? (
          <ActivityIndicator color={color.accent} />
        ) : !fits ? (
          <Text variant="body" tone="secondary">
            This clip runs {seconds.toFixed(1)} seconds. People can be replaced in {MOTION_MIN} to {MOTION_MAX} seconds at a time, so {seconds > MOTION_MAX ? 'split or trim it on the timeline first' : 'make it longer first'}.
          </Text>
        ) : (link.isError && !storage) || models.isError ? (
          <Text variant="body" tone="secondary">
            Couldn’t reach OpenRouter. Check your connection.
          </Text>
        ) : !model ? (
          <Text variant="body" tone="secondary">
            No model on OpenRouter can replace a person in a {ratio} film right now.
          </Text>
        ) : (
          <>
            <PerformerPicker film={id} label="Who goes in" onError={setError} />
            <Field label="Who comes out" aside="Optional">
              <TextInput
                value={who}
                onChangeText={(text) => setDraft(draftKey, text)}
                placeholder="The man in the long coat"
                placeholderTextColor={color.textTertiary}
                selectionColor={color.accent}
                accessibilityLabel="Who comes out"
                style={styles.input}
              />
            </Field>
            {choices.length > 1 ? (
              <Field label="Model" bare>
                <ChoiceRow label="Model" options={choices.map((m) => ({ value: m.id, label: m.name }))} value={model.id} onChange={(v) => choose(pickKey, { model: v })} />
              </Field>
            ) : null}
            <Field label="Resolution" bare>
              <ChoiceRow
                label="Resolution"
                options={sortResolutions(model.resolutions).map((r) => ({ value: r, label: r }))}
                value={resolution}
                onChange={(v) => choose(pickKey, { resolution: v })}
              />
            </Field>
            {hosted ? null : (
              <Text variant="caption" tone="secondary">
                This clip is only on your phone, so it goes to a model that takes videos directly. Add Cloudflare storage in Settings to use HappyWan as well.
              </Text>
            )}
            <Button title="Replace" detail={cost != null ? usd(cost) : undefined} icon={Sparkles} loading={start.isPending} disabled={!request} onPress={submit} />
            <Text variant="caption" tone="tertiary" style={styles.footnote}>
              {request?.motion && 'media_id' in request.motion && !takesInline(request.model) ? 'The shot waits in your Cloudflare storage until this is done. ' : ''}The shot and your picture go to the model through your OpenRouter account. Only use people who have agreed to it.
            </Text>
          </>
        )}

        {error ? (
          <Text variant="caption" tone="danger" accessibilityRole="alert">
            {error}
          </Text>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg },
  body: { paddingHorizontal: gutter, gap: space.xl },
  preview: { aspectRatio: 16 / 9, borderRadius: radius.lg, overflow: 'hidden', backgroundColor: color.surface },
  input: { color: color.text, fontFamily: font.regular, fontSize: 16, lineHeight: 22, padding: 0 },
  footnote: { textAlign: 'center' },
});
