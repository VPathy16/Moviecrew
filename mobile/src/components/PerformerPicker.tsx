import { router } from 'expo-router';
import { Camera, Images, type LucideIcon } from 'lucide-react-native';
import { useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet } from 'react-native';

import { color, radius, space } from '@/design/tokens';
import { addItem, photograph, removeItem } from '@/local/library';
import type { From } from '@/local/pick';
import { nameOf } from '@/lib/library';
import { useLibrary } from '@/state/library';
import { changeSetup, setupOf, useMotion } from '@/state/motion';

import { Field } from './Field';
import { ItemPicture } from './LibraryTile';
import { ScalePressable } from './Pressable';
import { needsSheet, SheetOffer } from './SheetOffer';
import { Text } from './Text';

/** The library's people, to put one in a shot. A new photo joins the library. */
export function PerformerPicker({ film, label, onError }: { film: string; label: string; onError: (message: string | null) => void }) {
  const chosen = useMotion((s) => setupOf(s, film).performer);
  const library = useLibrary((s) => s.items);
  const people = library.filter((x) => x.kind === 'person' && x.picture);
  const person = people.find((p) => p.id === chosen);
  const failed = useLibrary((s) => (chosen ? s.failed[chosen] : undefined));
  const [busy, setBusy] = useState<From | null>(null);

  const bring = async (from: From) => {
    onError(null);
    setBusy(from);
    const made = addItem('person');
    try {
      if (await photograph(made.id, from)) changeSetup(film, { performer: made.id });
      else removeItem(made.id);
    } catch (e) {
      removeItem(made.id);
      onError(e instanceof Error && e.message ? e.message : 'That photo couldn’t be opened. Try another one.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <Field label={label} bare>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row} accessibilityRole="radiogroup" accessibilityLabel={label}>
        <Add icon={Camera} label="Photograph someone" busy={busy === 'camera'} disabled={busy !== null} onPress={() => void bring('camera')} />
        <Add icon={Images} label="Choose a photo" busy={busy === 'gallery'} disabled={busy !== null} onPress={() => void bring('gallery')} />
        {people.map((p) => (
          <ScalePressable
            key={p.id}
            accessibilityRole="radio"
            accessibilityLabel={nameOf(p)}
            accessibilityHint="Hold to edit or remove"
            accessibilityState={{ selected: chosen === p.id, checked: chosen === p.id }}
            haptic="selection"
            onPress={() => changeSetup(film, { performer: p.id })}
            onLongPress={() => router.push({ pathname: '/library-item', params: { id: p.id } })}
            style={[styles.tile, chosen === p.id && styles.chosen]}
          >
            <ItemPicture item={p} />
          </ScalePressable>
        ))}
      </ScrollView>
      {person && needsSheet(person) ? <SheetOffer item={person} disabled={busy !== null} /> : null}
      {failed ? (
        <Text variant="caption" tone="danger" accessibilityRole="alert">
          {failed}
        </Text>
      ) : null}
    </Field>
  );
}

function Add({ icon: Icon, label, busy, disabled, onPress }: { icon: LucideIcon; label: string; busy: boolean; disabled: boolean; onPress: () => void }) {
  return (
    <ScalePressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} style={[styles.tile, styles.add]}>
      {busy ? <ActivityIndicator color={color.accent} /> : <Icon size={22} strokeWidth={2} color={color.text} />}
    </ScalePressable>
  );
}

const styles = StyleSheet.create({
  row: { gap: space.sm },
  tile: { width: 72, height: 96, borderRadius: radius.md, overflow: 'hidden', backgroundColor: color.surfaceRaised, borderWidth: 2, borderColor: 'transparent' },
  chosen: { borderColor: color.accent },
  add: { alignItems: 'center', justifyContent: 'center' },
});
