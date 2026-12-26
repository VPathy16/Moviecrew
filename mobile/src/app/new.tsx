import { Image } from 'expo-image';
import { router } from 'expo-router';
import { X } from 'lucide-react-native';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useCatalogue, useCreateFilm } from '@/api/queries';
import type { Format } from '@/api/schema';
import { Button } from '@/components/Button';
import { IconButton } from '@/components/IconButton';
import { PickSheet } from '@/components/PickSheet';
import { ScalePressable } from '@/components/Pressable';
import { lettering, Text } from '@/components/Text';
import { color, gutter, radius, space } from '@/design/tokens';
import { makeBoard } from '@/local/board';
import { useKeys } from '@/local/keys';
import { boardEstimate } from '@/lib/board';
import { castFrom } from '@/lib/library';
import { blockAt, GENRES, LOOKS } from '@/lib/looks';
import { usd } from '@/lib/pricing';
import { PICTURE_USD } from '@/providers/openrouter';
import { useLibrary } from '@/state/library';
import { useNewFilm } from '@/state/newFilm';

const LONGEST = 600;
const SHORTEST = 12;
const LOOK_WIDTH = 126;
const LANGUAGES = ['English', 'Tamil', 'Hindi', 'Telugu', 'Spanish', 'No dialogue'];
const LENGTHS = [1, 2, 3, 5, 8, 10, 15, 20, 30, 45, 60, 90, 120];
const SHAPES: Record<string, string> = { '16:9': 'Wide', '9:16': 'Upright' };

const lengthsFor = ({ target_minutes: [min, max] }: Format) => LENGTHS.filter((m) => m >= min && m <= max);

/** A working title until the crew names the film: the idea's first clause, cut at a word near 40 letters. */
function titleFrom(idea: string) {
  const clause = idea.split(/[.,;:!?]/)[0]?.trim() || idea;
  return clause.length <= 40 ? clause : `${clause.slice(0, 40).replace(/\s+\S*$/, '')}…`;
}

type Picking = 'length' | 'format' | 'language';

/** One question, a look, and the film is drawn as pictures. Everything else has a sensible answer already. */
export default function NewFilm() {
  const insets = useSafeAreaInsets();
  const { data } = useCatalogue();
  const picks = useNewFilm();
  const create = useCreateFilm();
  const hasKey = useKeys((k) => k.openrouter !== null);
  const library = useLibrary((s) => s.items);
  const [picking, setPicking] = useState<Picking | null>(null);
  const [error, setError] = useState<string | null>(null);

  const director = data?.director_styles.find((d) => d.id === picks.director) ?? data?.director_styles[0];
  const format = data?.formats.find((f) => f.id === picks.format) ?? data?.formats[0];
  const genre = data?.genres.find((g) => g.id === (picks.genre ?? director?.suits[0])) ?? data?.genres[0];
  if (!data || !director || !format || !genre) return null;

  const lengths = lengthsFor(format);
  const minutes = lengths.includes(picks.minutes) ? picks.minutes : lengths[0]!;
  const tier = data.tiers.find((t) => t.id === director.tier);
  const cast = picks.cast.flatMap((id) => library.find((x) => x.id === id) ?? []);
  const idea = picks.logline.trim();
  // Fewer words are set larger, like a poster's.
  const size = picks.logline.length < 60 ? 44 : picks.logline.length < 130 ? 34 : 26;

  const start = () => {
    if (!hasKey) return router.push('/settings');
    setError(null);
    create.mutate(
      { title: titleFrom(idea), logline: idea, genre: genre.id, format: format.id, director: director.id, language: picks.language, minutes, aspect_ratio: format.aspect_ratio, cast: castFrom(cast) },
      {
        onSuccess: (film) => {
          picks.reset();
          void makeBoard(film, data);
          router.replace({ pathname: '/film/[id]/story', params: { id: film.id } });
        },
        onError: (e) => setError(e.message || 'The film couldn’t be saved on this phone.'),
      },
    );
  };

  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[styles.header, { paddingTop: insets.top + space.sm }]}>
        <IconButton icon={X} label="Close" variant="ink" onPress={() => router.back()} />
      </View>
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <View style={styles.question}>
          {picks.logline ? null : (
            // Android sets a placeholder with the font's own tall lines, so the question is drawn here.
            <Text variant="hero" maxFontSizeMultiplier={1.2} importantForAccessibility="no" accessibilityElementsHidden style={[styles.idea, styles.hint, { fontSize: size, lineHeight: size * 1.24 }]}>
              What’s your film about?
            </Text>
          )}
          <TextInput
            value={picks.logline}
            onChangeText={(text) => picks.set({ logline: text.slice(0, LONGEST) })}
            multiline
            scrollEnabled={false}
            autoFocus={!picks.logline}
            textAlignVertical="top"
            selectionColor={color.marigold}
            cursorColor={color.marigold}
            maxFontSizeMultiplier={1.2}
            accessibilityLabel="What’s your film about?"
            style={[lettering(picks.logline), styles.idea, { fontSize: size, lineHeight: size * 1.24 }]}
          />
        </View>

        <View style={styles.group}>
          <Text variant="label" style={styles.pad}>
            What kind of story
          </Text>
          <PictureRow tall cards={data.genres} pictures={GENRES} value={genre.id} onPick={(id) => picks.set({ genre: id })} />
        </View>

        <View style={styles.group}>
          <Text variant="label" style={styles.pad}>
            How it looks
          </Text>
          <PictureRow cards={data.director_styles} pictures={LOOKS} value={director.id} onPick={(id) => picks.set({ director: id })} />
          <Text variant="caption" style={styles.pad}>
            {director.tagline}.{tier ? ` Its video costs about ${usd(tier.usd_per_second)} a second.` : ''}
          </Text>
        </View>

        <View style={[styles.chips, styles.pad]}>
          <Chip label={`${minutes} min`} says="Length" onPress={() => setPicking('length')} />
          <Chip label={SHAPES[format.aspect_ratio] ?? format.aspect_ratio} says={`Format, ${format.label}`} onPress={() => setPicking('format')} />
          <Chip label={picks.language} says="Language" onPress={() => setPicking('language')} />
          <Chip label={cast.length ? `Cast: ${cast.length}` : 'Cast'} says="Cast from your library" onPress={() => router.push('/new-cast')} />
        </View>
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: insets.bottom + space.lg }]}>
        {error ? (
          <Text variant="caption" accessibilityRole="alert">
            {error}
          </Text>
        ) : null}
        <Button
          title="See it as pictures"
          detail={`about ${usd(boardEstimate(minutes, PICTURE_USD))}`}
          loading={create.isPending}
          disabled={idea.length < SHORTEST}
          accessibilityHint="Writes the story and draws a picture of every shot. No video is made yet."
          onPress={start}
        />
      </View>

      {picking === 'length' ? <PickSheet title="How long is it?" options={lengths.map((m) => ({ value: m, label: `${m} ${m === 1 ? 'minute' : 'minutes'}` }))} value={minutes} onPick={(v) => picks.set({ minutes: v })} onClose={() => setPicking(null)} /> : null}
      {picking === 'format' ? (
        <PickSheet
          title="What are you making?"
          options={data.formats.map((f) => ({ value: f.id, label: f.label, detail: `${f.tagline}. ${SHAPES[f.aspect_ratio] ?? f.aspect_ratio} picture.` }))}
          value={format.id}
          onPick={(v) => picks.set({ format: v })}
          onClose={() => setPicking(null)}
        />
      ) : null}
      {picking === 'language' ? <PickSheet title="What do they speak?" options={LANGUAGES.map((l) => ({ value: l, label: l }))} value={picks.language} onPick={(v) => picks.set({ language: v })} onClose={() => setPicking(null)} /> : null}
    </KeyboardAvoidingView>
  );
}

type Card = { id: string; label: string; tagline: string };

/** Pictures side by side to choose one of, opened at the chosen one. */
function PictureRow({ cards, pictures, value, tall, onPick }: { cards: readonly Card[]; pictures: Record<string, number>; value: string; tall?: boolean; onPick: (id: string) => void }) {
  const [startX] = useState(() => Math.max(0, cards.findIndex((d) => d.id === value)) * (LOOK_WIDTH + space.md));
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.looks} contentOffset={{ x: startX, y: 0 }} accessibilityRole="radiogroup" keyboardShouldPersistTaps="handled">
      {cards.map((d, i) => {
        const on = d.id === value;
        // The page is vermilion, so no card is.
        const block = blockAt([0, 1, 3][i % 3]!);
        const picture = pictures[d.id];
        const plain = tall && picture ? { fill: color.ink, ink: color.cream } : block;
        return (
          <ScalePressable
            key={d.id}
            accessibilityRole="radio"
            accessibilityLabel={`${d.label}. ${d.tagline}`}
            accessibilityState={{ checked: on }}
            haptic="selection"
            onPress={() => onPick(d.id)}
            style={[styles.look, tall && picture !== undefined && styles.tall, !picture && styles.flat, { backgroundColor: plain.fill }, on && styles.chosen]}
          >
            {picture ? <Image source={picture} style={styles.lookPicture} contentFit="cover" /> : null}
            <View style={[styles.lookName, tall && picture !== undefined && styles.oneLine]}>
              <Text variant="button" numberOfLines={2} maxFontSizeMultiplier={1} style={[styles.lookWords, { color: plain.ink }]}>
                {d.label}
              </Text>
            </View>
          </ScalePressable>
        );
      })}
    </ScrollView>
  );
}

function Chip({ label, says, onPress }: { label: string; says: string; onPress: () => void }) {
  return (
    <ScalePressable accessibilityRole="button" accessibilityLabel={`${says}: ${label}`} onPress={onPress} style={styles.chip}>
      <Text variant="bodyStrong" numberOfLines={1}>
        {label}
      </Text>
    </ScalePressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.vermilion },
  header: { flexDirection: 'row', paddingHorizontal: gutter, paddingBottom: space.sm },
  body: { flexGrow: 1, gap: space.xl, paddingTop: space.sm, paddingBottom: space.xl },
  question: { flexGrow: 1, minHeight: 170, marginHorizontal: gutter },
  idea: { flexGrow: 1, padding: 0, color: color.cream, textTransform: 'none' },
  hint: { position: 'absolute', left: 0, right: 0, top: 0, opacity: 0.62, pointerEvents: 'none' },
  group: { gap: space.md },
  pad: { paddingHorizontal: gutter },
  looks: { gap: space.md, paddingHorizontal: gutter, paddingVertical: space.xs },
  look: { width: LOOK_WIDTH, height: 184, borderRadius: radius.lg, overflow: 'hidden', borderWidth: 4, borderColor: 'transparent' },
  tall: { height: 206 },
  oneLine: { height: 38 },
  flat: { height: 76, justifyContent: 'center' },
  chosen: { borderColor: color.cream },
  lookPicture: { flex: 1, margin: -4, marginBottom: 0 },
  lookName: { height: 54, justifyContent: 'center', paddingHorizontal: space.sm },
  lookWords: { fontSize: 18, lineHeight: 22 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: { flexGrow: 1, minHeight: 50, paddingHorizontal: space.md, alignItems: 'center', justifyContent: 'center', borderRadius: 14, backgroundColor: color.ink },
  footer: { gap: space.sm, paddingHorizontal: gutter, paddingTop: space.md },
});
