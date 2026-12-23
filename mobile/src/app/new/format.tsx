import { router } from 'expo-router';
import { ArrowRight } from 'lucide-react-native';
import { StyleSheet, View } from 'react-native';

import { useCatalogue } from '@/api/queries';
import { AspectGlyph } from '@/components/AspectGlyph';
import { Button } from '@/components/Button';
import { SelectableCard } from '@/components/SelectableCard';
import { StepScaffold } from '@/components/StepScaffold';
import { Text } from '@/components/Text';
import { space } from '@/design/tokens';
import { closeNewFilm, STEP_COUNT, stepNumber } from '@/lib/newFilmFlow';
import { useNewFilm } from '@/state/newFilm';

function minutesLabel([low, high]: readonly [number, number]) {
  return `${low}–${high} min`;
}

export default function FormatStep() {
  const { data } = useCatalogue();
  const format = useNewFilm((s) => s.format);
  const set = useNewFilm((s) => s.set);

  return (
    <StepScaffold
      step={stepNumber('format')}
      steps={STEP_COUNT}
      eyebrow="Format"
      title="How will people watch it?"
      subtitle="Sets the frame shape and how long the story runs."
      onClose={closeNewFilm}
      footer={
        <Button title="Continue" trailingIcon={ArrowRight} disabled={!format} onPress={() => router.push('/new/director')} />
      }
    >
      <View style={styles.list} accessibilityRole="radiogroup">
        {(data?.formats ?? []).map((f) => {
          const selected = format === f.id;
          return (
            <SelectableCard
              key={f.id}
              selected={selected}
              label={`${f.label}, ${f.aspect_ratio}, ${minutesLabel(f.target_minutes)}`}
              hint={f.tagline}
              onPress={() => set({ format: f.id, minutes: Math.min(Math.max(2, f.target_minutes[0]), f.target_minutes[1]) })}
            >
              <View style={styles.card}>
                <AspectGlyph ratio={f.aspect_ratio} active={selected} />
                <View style={styles.text}>
                  <Text variant="headline">{f.label}</Text>
                  <Text variant="caption" tone="secondary">
                    {f.tagline}
                  </Text>
                </View>
                <View style={styles.meta}>
                  <Text variant="numeric">{f.aspect_ratio}</Text>
                  <Text variant="caption" tone="tertiary">
                    {minutesLabel(f.target_minutes)}
                  </Text>
                </View>
              </View>
            </SelectableCard>
          );
        })}
      </View>
    </StepScaffold>
  );
}

const styles = StyleSheet.create({
  list: { gap: space.md },
  card: { flexDirection: 'row', alignItems: 'center', gap: space.lg, padding: space.lg, paddingRight: space.huge },
  text: { flex: 1, gap: space.xxs },
  meta: { alignItems: 'flex-end', gap: space.xxs },
});
