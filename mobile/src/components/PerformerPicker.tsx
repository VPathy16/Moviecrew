import { Image } from 'expo-image';
import { Camera, Images, type LucideIcon } from 'lucide-react-native';
import { useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, StyleSheet } from 'react-native';

import { color, radius, space } from '@/design/tokens';
import { personUri } from '@/local/media';
import { bringPerformer, removePerformer, type From } from '@/local/motion';
import { changeSetup, setupOf, useMotion } from '@/state/motion';

import { Field } from './Field';
import { ScalePressable } from './Pressable';

/** Photos of people to put in a shot. They are kept for every film; hold one to remove it. */
export function PerformerPicker({ film, label, onError }: { film: string; label: string; onError: (message: string | null) => void }) {
  const chosen = useMotion((s) => setupOf(s, film).performer);
  const performers = useMotion((s) => s.performers);
  const [busy, setBusy] = useState<From | null>(null);

  const bring = async (from: From) => {
    onError(null);
    setBusy(from);
    try {
      await bringPerformer(film, from);
    } catch (e) {
      onError(e instanceof Error && e.message ? e.message : 'That photo couldn’t be opened. Try another one.');
    } finally {
      setBusy(null);
    }
  };

  const askRemove = (id: string) =>
    Alert.alert('Remove this photo?', 'Shots already made with it stay.', [
      { text: 'Keep', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => removePerformer(id) },
    ]);

  return (
    <Field label={label}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row} accessibilityRole="radiogroup" accessibilityLabel={label}>
        <Add icon={Camera} label="Photograph someone" busy={busy === 'camera'} disabled={busy !== null} onPress={() => void bring('camera')} />
        <Add icon={Images} label="Choose a photo" busy={busy === 'gallery'} disabled={busy !== null} onPress={() => void bring('gallery')} />
        {performers.map((p, i) => (
          <ScalePressable
            key={p.id}
            accessibilityRole="radio"
            accessibilityLabel={`Person ${i + 1}`}
            accessibilityHint="Hold to remove the photo"
            accessibilityState={{ selected: chosen === p.id, checked: chosen === p.id }}
            haptic="selection"
            onPress={() => changeSetup(film, { performer: p.id })}
            onLongPress={() => askRemove(p.id)}
            style={[styles.tile, chosen === p.id && styles.chosen]}
          >
            <Image source={{ uri: personUri(p.id) }} style={StyleSheet.absoluteFill} contentFit="cover" />
          </ScalePressable>
        ))}
      </ScrollView>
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
  add: { alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth, borderColor: color.hairlineStrong },
});
