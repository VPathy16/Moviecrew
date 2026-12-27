import { Camera, Images, Paintbrush, ScanFace, type LucideIcon } from 'lucide-react-native';
import { useState } from 'react';
import { ActivityIndicator, StyleSheet, TextInput, View } from 'react-native';

import { color, font, radius, space } from '@/design/tokens';
import { changeItem, draw, photograph, restorePhoto } from '@/local/library';
import type { From } from '@/local/pick';
import { photoOf, type Kind, type LibraryItem } from '@/lib/library';
import { usd } from '@/lib/pricing';
import { PICTURE_USD } from '@/providers/openrouter';
import { useLibrary } from '@/state/library';

import { Field } from './Field';
import { ItemPicture, KIND_ICON } from './LibraryTile';
import { ScalePressable } from './Pressable';
import { SheetOffer } from './SheetOffer';
import { Text } from './Text';

const LOOK_HINT: Record<Kind, string> = {
  person: 'Age, build, face, hair, clothes and their colours. Leave empty if the photo says it all.',
  place: 'Layout, materials, light. Leave empty if the photo says it all.',
  object: 'Shape, size, material, colour, wear. Leave empty if the photo says it all.',
};

/** Picture, name and look of one library entry. Every change is kept as it is made. `style` is the film's look, for drawing. */
export function ItemEditor({ item, style }: { item: LibraryItem; style?: string }) {
  const drawing = useLibrary((s) => Boolean(s.drawing[item.id]));
  const failed = useLibrary((s) => s.failed[item.id]);
  const [busy, setBusy] = useState<From | null>(null);
  const [error, setError] = useState<string | null>(null);
  const Icon = KIND_ICON[item.kind];
  const known = Boolean(item.look.trim() || item.name.trim() || item.picture);
  const photo = photoOf(item);

  const bring = async (from: From) => {
    setError(null);
    setBusy(from);
    try {
      await photograph(item.id, from);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : 'That photo couldn’t be opened. Try another one.');
    } finally {
      setBusy(null);
    }
  };

  const redraw = () => {
    setError(null);
    void draw(item.id, style);
  };

  const idle = !drawing && !busy;
  // A person's offer says itself why a drawing failed.
  const trouble = error ?? (item.kind === 'person' ? null : failed);
  return (
    <View style={styles.stack}>
      <View style={[styles.picture, item.kind === 'person' && item.drawn && styles.sheet]} accessible accessibilityRole="image" accessibilityLabel={item.picture ? `Picture of ${item.name || 'this entry'}` : 'No picture yet'}>
        <ItemPicture item={item} whole />
        {drawing ? (
          <View style={styles.busy}>
            <ActivityIndicator color={color.accent} />
            <Text variant="caption" tone="secondary">
              {item.kind === 'person' ? 'Drawing the character sheet' : 'Drawing'}
            </Text>
          </View>
        ) : item.picture ? null : (
          <Icon size={36} strokeWidth={1.4} color={color.textTertiary} />
        )}
      </View>

      {/* An uploaded photo is turned into a character sheet next; before there is one, adding it comes first. */}
      {item.kind === 'person' && item.picture ? <SheetOffer item={item} style={style} disabled={!idle} main={!item.drawn} /> : null}

      <View style={styles.actions}>
        <Action icon={Camera} label="Camera" busy={busy === 'camera'} disabled={!idle} onPress={() => void bring('camera')} />
        <Action icon={Images} label="Gallery" busy={busy === 'gallery'} disabled={!idle} onPress={() => void bring('gallery')} />
        {item.drawn && photo ? <Action icon={ScanFace} label="Your photo" hint="Goes back to the photo this was drawn from" disabled={!idle} onPress={() => restorePhoto(item.id)} /> : null}
        {item.kind === 'person' ? null : (
          <Action
            icon={Paintbrush}
            label={`${item.drawn ? 'Again' : 'Draw'}, ${usd(PICTURE_USD)}`}
            hint={item.picture ? 'Draws a new picture from this one and the words below' : 'Draws a picture from the words below'}
            disabled={!idle || !known}
            onPress={redraw}
          />
        )}
      </View>

      {item.kind === 'person' && !item.picture ? <SheetOffer item={item} style={style} disabled={!idle || !known} /> : null}

      {trouble ? (
        <Text variant="caption" tone="danger" accessibilityRole="alert">
          {trouble}
        </Text>
      ) : null}

      <Field label="Name">
        <TextInput
          value={item.name}
          onChangeText={(name) => changeItem(item.id, { name })}
          placeholder={{ person: 'Meera', place: 'Tea stall', object: 'Brass kettle' }[item.kind]}
          placeholderTextColor={color.textTertiary}
          selectionColor={color.accent}
          accessibilityLabel="Name"
          maxLength={60}
          style={styles.name}
        />
      </Field>
      <Field label="What it looks like">
        <TextInput
          value={item.look}
          onChangeText={(look) => changeItem(item.id, { look })}
          placeholder={LOOK_HINT[item.kind]}
          placeholderTextColor={color.textTertiary}
          selectionColor={color.accent}
          accessibilityLabel="What it looks like"
          multiline
          textAlignVertical="top"
          maxLength={800}
          style={styles.look}
        />
      </Field>
    </View>
  );
}

function Action({ icon: Icon, label, hint, busy, disabled, onPress }: { icon: LucideIcon; label: string; hint?: string; busy?: boolean; disabled: boolean; onPress: () => void }) {
  return (
    <ScalePressable accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint} accessibilityState={{ disabled, busy }} disabled={disabled} onPress={onPress} style={styles.action}>
      {busy ? <ActivityIndicator color={color.accent} /> : <Icon size={20} strokeWidth={2} color={color.text} />}
      <Text variant="caption" tone="secondary" numberOfLines={1}>
        {label}
      </Text>
    </ScalePressable>
  );
}

const styles = StyleSheet.create({
  stack: { gap: space.xl },
  picture: {
    aspectRatio: 4 / 3,
    borderRadius: radius.lg,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.surface,
  },
  sheet: { aspectRatio: 16 / 9 },
  busy: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', gap: space.sm, backgroundColor: color.scrim },
  actions: { flexDirection: 'row', gap: space.sm },
  action: {
    flex: 1,
    height: 64,
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.xs,
    borderRadius: radius.md,
    backgroundColor: color.surfaceRaised,
  },
  name: { color: color.text, fontFamily: font.medium, fontSize: 17, padding: 0 },
  look: { minHeight: 84, color: color.text, fontFamily: font.regular, fontSize: 15, lineHeight: 21, padding: 0 },
});
