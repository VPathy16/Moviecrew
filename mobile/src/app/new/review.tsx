import { router, type Href } from 'expo-router';
import { Clapperboard, Pencil } from 'lucide-react-native';
import { StyleSheet, View } from 'react-native';

import { useCatalogue, useCreateFilm } from '@/api/queries';
import { Button } from '@/components/Button';
import { IconButton } from '@/components/IconButton';
import { StepScaffold } from '@/components/StepScaffold';
import { Text } from '@/components/Text';
import { color, radius, space } from '@/design/tokens';
import { castFrom, nameOf } from '@/lib/library';
import { closeNewFilm, STEP_COUNT, stepNumber } from '@/lib/newFilmFlow';
import { filmCost, perSecond, rangeLabel, TAKES_PER_SECOND } from '@/lib/pricing';
import { useLibrary } from '@/state/library';
import { useNewFilm } from '@/state/newFilm';

/** A working title: the logline's first clause, cut at a word near 40 characters. */
function titleFrom(logline: string) {
  const clause = logline.split(/[.,;:!?]/)[0]?.trim() || logline;
  if (clause.length <= 40) return clause;
  return `${clause.slice(0, 40).replace(/\s+\S*$/, '')}…`;
}

export default function ReviewStep() {
  const { data } = useCatalogue();
  const film = useNewFilm();
  const start = useCreateFilm();
  const library = useLibrary((s) => s.items);
  const cast = film.cast.flatMap((id) => library.find((x) => x.id === id) ?? []);

  const genre = data?.genres.find((g) => g.id === film.genre);
  const format = data?.formats.find((f) => f.id === film.format);
  const director = data?.director_styles.find((d) => d.id === film.director);
  const tier = data?.tiers.find((t) => t.id === director?.tier);
  if (!genre || !format || !director || !tier) return null;

  const cost = filmCost(tier.usd_per_second, film.minutes);

  const rows: { label: string; value: string; edit: Href }[] = [
    { label: 'Genre', value: genre.label, edit: '/new' },
    { label: 'Format', value: `${format.label} · ${format.aspect_ratio}`, edit: '/new/format' },
    { label: 'Director', value: director.label, edit: '/new/director' },
    { label: 'Cast', value: cast.map(nameOf).join(', ') || 'Invented with the story', edit: '/new/cast' },
    { label: 'Length', value: `${film.minutes} min · ${film.language}`, edit: '/new/story' },
  ];

  const begin = () => {
    const logline = film.logline.trim();
    start.mutate(
      {
        title: titleFrom(logline),
        logline,
        genre: genre.id,
        format: format.id,
        director: director.id,
        language: film.language,
        minutes: film.minutes,
        aspect_ratio: format.aspect_ratio,
        cast: castFrom(cast),
      },
      {
        onSuccess: ({ id }) => {
          film.reset();
          router.dismissAll();
          router.push({ pathname: '/film/[id]/timeline', params: { id } });
        },
      },
    );
  };

  return (
    <StepScaffold
      step={stepNumber('review')}
      steps={STEP_COUNT}
      eyebrow="Review"
      title="Ready to roll"
      onClose={closeNewFilm}
      footer={<Button title="Start film" icon={Clapperboard} loading={start.isPending} onPress={begin} />}
    >
      <View style={styles.stack}>
        {start.error ? (
          <View style={styles.error} accessibilityRole="alert">
            <Text variant="bodyStrong" style={{ color: color.danger }}>
              Couldn’t start the film
            </Text>
            <Text variant="caption" tone="secondary">
              {start.error.message}
            </Text>
          </View>
        ) : null}
        <View style={styles.logline}>
          <Text variant="label" tone="tertiary" caps>
            Logline
          </Text>
          <Text variant="body">{film.logline.trim()}</Text>
        </View>

        <View style={styles.card}>
          {rows.map((row, i) => (
            <View key={row.label} style={[styles.row, i > 0 && styles.rowBorder]}>
              <View style={styles.rowText}>
                <Text variant="caption" tone="tertiary">
                  {row.label}
                </Text>
                <Text variant="bodyStrong">{row.value}</Text>
              </View>
              <IconButton icon={Pencil} variant="plain" label={`Change ${row.label.toLowerCase()}`} onPress={() => router.navigate(row.edit)} />
            </View>
          ))}
        </View>

        <View style={[styles.card, styles.cost]}>
          <View style={styles.costHead}>
            <Text variant="label" tone="tertiary" caps>
              Estimated generation
            </Text>
            <Text variant="caption" tone="secondary">
              {tier.label} · {perSecond(tier.usd_per_second)}
            </Text>
          </View>
          <Text variant="hero" accessibilityLabel={`Between ${rangeLabel(cost).replace('–', 'and')}`}>
            {rangeLabel(cost)}
          </Text>
          <Text variant="caption" tone="secondary">
            From one take per second up to about {TAKES_PER_SECOND} takes for every second you keep. You see the price of each shot before it
            renders.
          </Text>
        </View>

      </View>
    </StepScaffold>
  );
}

const styles = StyleSheet.create({
  stack: { gap: space.xl },
  logline: { gap: space.sm },
  card: {
    backgroundColor: color.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairline,
    paddingHorizontal: space.lg,
  },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: space.md },
  rowBorder: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.hairline },
  rowText: { flex: 1, gap: space.xxs },
  cost: { paddingVertical: space.xl, gap: space.sm },
  costHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' },
  error: { padding: space.lg, borderRadius: radius.lg, backgroundColor: 'rgba(255,90,95,0.10)', gap: space.xs },
});
