import { router, useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ItemEditor } from '@/components/ItemEditor';
import { RemoveItem } from '@/components/RemoveItem';
import { SheetHeader } from '@/components/SheetHeader';
import { gutter, space } from '@/design/tokens';
import { removeIfBlank } from '@/local/library';
import { nameOf } from '@/lib/library';
import { useLibrary } from '@/state/library';

/** One library entry, new or old. */
export default function LibraryItemSheet() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const item = useLibrary((s) => s.items.find((x) => x.id === id));
  useEffect(() => () => removeIfBlank(id), [id]);
  if (!item) return null;
  return (
    <View style={{ flex: 1 }}>
      <SheetHeader title={item.name.trim() || `New ${item.kind}`} subtitle="Kept for all your films" action={<RemoveItem item={item} done={router.back} />} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: gutter, paddingBottom: insets.bottom + space.xxl }} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets accessibilityLabel={nameOf(item)}>
        <ItemEditor item={item} />
      </ScrollView>
    </View>
  );
}
