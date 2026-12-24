import { router } from 'expo-router';
import { ArrowRight } from 'lucide-react-native';
import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/Button';
import { AddTile, LibraryTile } from '@/components/LibraryTile';
import { StepScaffold } from '@/components/StepScaffold';
import { Text } from '@/components/Text';
import { space } from '@/design/tokens';
import { addItem } from '@/local/library';
import { KINDS, nameOf, type Kind } from '@/lib/library';
import { closeNewFilm, STEP_COUNT, stepNumber } from '@/lib/newFilmFlow';
import { useLibrary } from '@/state/library';
import { useNewFilm } from '@/state/newFilm';

/** Optional: people, places and objects from the library that the story must use. */
export default function CastStep() {
  const items = useLibrary((s) => s.items);
  const cast = useNewFilm((s) => s.cast);
  const set = useNewFilm((s) => s.set);
  const chosen = cast.filter((id) => items.some((x) => x.id === id)).length;

  const toggle = (id: string) => set({ cast: cast.includes(id) ? cast.filter((x) => x !== id) : [...cast, id] });
  const add = (kind: Kind) => {
    const item = addItem(kind);
    set({ cast: [...cast, item.id] });
    router.push({ pathname: '/library-item', params: { id: item.id } });
  };

  return (
    <StepScaffold
      step={stepNumber('cast')}
      steps={STEP_COUNT}
      eyebrow="Cast"
      title="Who and what is in it?"
      subtitle="Pick from your library and the story is written around them. Or skip this and let Claude invent the cast."
      onClose={closeNewFilm}
      footer={<Button title={chosen ? `Continue with ${chosen}` : 'Skip'} trailingIcon={ArrowRight} onPress={() => router.push('/new/story')} />}
    >
      <View style={styles.sections}>
        {KINDS.map(({ value: kind, label, one }) => (
          <View key={kind} style={styles.section}>
            <Text variant="label" tone="tertiary" caps accessibilityRole="header">
              {label}
            </Text>
            <View style={styles.grid}>
              <AddTile label={`Add ${one}`} onPress={() => add(kind)} />
              {items
                .filter((x) => x.kind === kind)
                .map((x) => (
                  <LibraryTile
                    key={x.id}
                    kind={kind}
                    name={nameOf(x)}
                    item={x}
                    hint="Hold to edit"
                    selected={cast.includes(x.id)}
                    onPress={() => toggle(x.id)}
                    onLongPress={() => router.push({ pathname: '/library-item', params: { id: x.id } })}
                  />
                ))}
            </View>
          </View>
        ))}
      </View>
    </StepScaffold>
  );
}

const styles = StyleSheet.create({
  sections: { gap: space.xxxl },
  section: { gap: space.md },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.lg },
});
