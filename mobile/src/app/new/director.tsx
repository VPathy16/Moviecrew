import { router } from 'expo-router';
import { ArrowRight } from 'lucide-react-native';
import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';

import { useCatalogue } from '@/api/queries';
import { Button } from '@/components/Button';
import { DirectorCard } from '@/components/DirectorCard';
import { StepScaffold } from '@/components/StepScaffold';
import { Text } from '@/components/Text';
import { space } from '@/design/tokens';
import { closeNewFilm, STEP_COUNT, stepNumber } from '@/lib/newFilmFlow';
import { costLevel } from '@/lib/pricing';
import { useNewFilm } from '@/state/newFilm';

export default function DirectorStep() {
  const { data } = useCatalogue();
  const genre = useNewFilm((s) => s.genre);
  const director = useNewFilm((s) => s.director);
  const set = useNewFilm((s) => s.set);

  const { suited, others, genreLabel } = useMemo(() => {
    const styles = data?.director_styles ?? [];
    return {
      suited: styles.filter((d) => genre && d.suits.includes(genre)),
      others: styles.filter((d) => !genre || !d.suits.includes(genre)),
      genreLabel: data?.genres.find((g) => g.id === genre)?.label ?? '',
    };
  }, [data, genre]);

  if (!data) return null;
  const rates = data.tiers.map((t) => t.usd_per_second);

  const section = (title: string, items: typeof suited) =>
    items.length ? (
      <View style={styles.section}>
        <Text variant="label" tone="tertiary" caps accessibilityRole="header">
          {title}
        </Text>
        {items.map((d) => {
          const tier = data.tiers.find((t) => t.id === d.tier);
          if (!tier) return null;
          return (
            <DirectorCard
              key={d.id}
              style={d}
              tier={tier}
              level={costLevel(tier.usd_per_second, rates)}
              genres={data.genres}
              selected={director === d.id}
              onPress={() => set({ director: d.id })}
            />
          );
        })}
      </View>
    ) : null;

  return (
    <StepScaffold
      step={stepNumber('director')}
      steps={STEP_COUNT}
      eyebrow="Director"
      title="Who’s behind the camera?"
      subtitle="A director style sets the look and pacing, and the quality tier you pay for."
      onClose={closeNewFilm}
      footer={
        <Button title="Continue" trailingIcon={ArrowRight} disabled={!director} onPress={() => router.push('/new/story')} />
      }
    >
      <View style={styles.sections} accessibilityRole="radiogroup">
        {section(genreLabel ? `Made for ${genreLabel.toLowerCase()}` : 'Styles', suited)}
        {section(suited.length ? 'More styles' : 'All styles', others)}
      </View>
    </StepScaffold>
  );
}

const styles = StyleSheet.create({
  sections: { gap: space.xxxl },
  section: { gap: space.md },
});
