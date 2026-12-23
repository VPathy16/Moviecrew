import { router } from 'expo-router';
import { ArrowRight } from 'lucide-react-native';
import { StyleSheet, View } from 'react-native';

import { useCatalogue } from '@/api/queries';
import { Button } from '@/components/Button';
import { GenreTile } from '@/components/GenreTile';
import { StepScaffold } from '@/components/StepScaffold';
import { space } from '@/design/tokens';
import { closeNewFilm, STEP_COUNT, stepNumber } from '@/lib/newFilmFlow';
import { useNewFilm } from '@/state/newFilm';

export default function GenreStep() {
  const { data } = useCatalogue();
  const genre = useNewFilm((s) => s.genre);
  const set = useNewFilm((s) => s.set);
  const genres = data?.genres ?? [];

  const rows: (typeof genres)[] = [];
  for (let i = 0; i < genres.length; i += 2) rows.push(genres.slice(i, i + 2));

  return (
    <StepScaffold
      step={stepNumber('genre')}
      steps={STEP_COUNT}
      eyebrow="New film"
      title="What kind of story?"
      subtitle="The genre shapes how your writer builds every scene."
      onClose={closeNewFilm}
      footer={
        <Button title="Continue" trailingIcon={ArrowRight} disabled={!genre} onPress={() => router.push('/new/format')} />
      }
    >
      <View style={styles.grid} accessibilityRole="radiogroup">
        {rows.map((row) => (
          <View key={row.map((g) => g.id).join()} style={styles.row}>
            {row.map((g) => (
              <GenreTile key={g.id} genre={g} selected={genre === g.id} onPress={() => set({ genre: g.id })} />
            ))}
            {row.length === 1 ? <View style={{ flex: 1 }} /> : null}
          </View>
        ))}
      </View>
    </StepScaffold>
  );
}

const styles = StyleSheet.create({
  grid: { gap: space.md },
  row: { flexDirection: 'row', gap: space.md },
});
