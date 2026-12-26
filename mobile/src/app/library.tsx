import { router, useLocalSearchParams } from 'expo-router';
import { ChevronLeft, Plus } from 'lucide-react-native';
import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/Button';
import { ChoiceRow } from '@/components/ChoiceRow';
import { IconButton } from '@/components/IconButton';
import { LibraryTile } from '@/components/LibraryTile';
import { askRemove } from '@/components/RemoveItem';
import { Text } from '@/components/Text';
import { color, gutter, space } from '@/design/tokens';
import { addItem } from '@/local/library';
import { KINDS, nameOf, type Kind } from '@/lib/library';
import { useLibrary } from '@/state/library';

const EMPTY: Record<Kind, string> = {
  person: 'Add a person once, from a photo or a description, and cast them in any film.',
  place: 'Add a place once and return to it in any shot.',
  object: 'Add a thing that has to look the same every time it is seen.',
};

/** Every person, place and object, shared by all films. */
export default function Library() {
  const insets = useSafeAreaInsets();
  const { kind: first } = useLocalSearchParams<{ kind?: Kind }>();
  const [kind, setKind] = useState<Kind>(first ?? 'person');
  const all = useLibrary((s) => s.items);
  const items = all.filter((x) => x.kind === kind);
  const one = KINDS.find((k) => k.value === kind)!.one;
  const add = () => router.push({ pathname: '/library-item', params: { id: addItem(kind).id } });

  return (
    <View style={[styles.root, { paddingTop: insets.top + space.sm }]}>
      <View style={styles.header}>
        <IconButton icon={ChevronLeft} label="Back" onPress={() => router.back()} />
        <Text variant="cardTitle" accessibilityRole="header" style={styles.title}>
          Library
        </Text>
        <IconButton icon={Plus} label={`Add ${one}`} variant="accent" onPress={add} />
      </View>
      <View style={styles.kinds}>
        <ChoiceRow label="Show" options={KINDS} value={kind} onChange={setKind} />
      </View>
      {items.length ? (
        <ScrollView contentContainerStyle={[styles.grid, { paddingBottom: insets.bottom + space.huge }]}>
          {items.map((item) => (
            <LibraryTile
              key={item.id}
              kind={item.kind}
              name={nameOf(item)}
              item={item}
              hint="Opens it. Hold to remove it"
              onPress={() => router.push({ pathname: '/library-item', params: { id: item.id } })}
              onLongPress={() => askRemove(item)}
            />
          ))}
        </ScrollView>
      ) : (
        <View style={styles.empty}>
          <Text variant="title" style={styles.center}>
            No {KINDS.find((k) => k.value === kind)!.label.toLowerCase()} yet
          </Text>
          <Text variant="body" tone="secondary" style={styles.center}>
            {EMPTY[kind]}
          </Text>
          <Button title={`Add ${one}`} icon={Plus} onPress={add} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: gutter },
  title: { flex: 1, textAlign: 'center' },
  kinds: { paddingHorizontal: gutter, paddingVertical: space.xl },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.lg, paddingHorizontal: gutter },
  empty: { flex: 1, justifyContent: 'center', gap: space.lg, paddingHorizontal: gutter, paddingBottom: space.huge * 2 },
  center: { textAlign: 'center' },
});
