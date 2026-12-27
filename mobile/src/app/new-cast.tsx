import { router } from 'expo-router';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AddTile, LibraryTile } from '@/components/LibraryTile';
import { SheetHeader } from '@/components/SheetHeader';
import { SheetOffers } from '@/components/SheetOffer';
import { Text } from '@/components/Text';
import { gutter, space } from '@/design/tokens';
import { addItem } from '@/local/library';
import { KINDS, nameOf, type Kind } from '@/lib/library';
import { useLibrary } from '@/state/library';
import { useNewFilm } from '@/state/newFilm';

/** People, places and objects from the library that the new film's story must use. */
export default function NewCast() {
  const insets = useSafeAreaInsets();
  const items = useLibrary((s) => s.items);
  const cast = useNewFilm((s) => s.cast);
  const set = useNewFilm((s) => s.set);

  const toggle = (id: string) => set({ cast: cast.includes(id) ? cast.filter((x) => x !== id) : [...cast, id] });
  const add = (kind: Kind) => {
    const item = addItem(kind);
    set({ cast: [...cast, item.id] });
    router.push({ pathname: '/library-item', params: { id: item.id } });
  };

  return (
    <View style={{ flex: 1 }}>
      <SheetHeader title="Who is in it?" subtitle="The story is written around the ones you pick. Pick nobody and the crew invents them." />
      <ScrollView contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + space.xxl }]}>
        {KINDS.map(({ value: kind, label, one }) => (
          <View key={kind} style={styles.section}>
            <Text variant="label" accessibilityRole="header">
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
            {kind === 'person' ? <SheetOffers items={items.filter((x) => cast.includes(x.id))} /> : null}
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: gutter, gap: space.xxl },
  section: { gap: space.md },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md },
});
