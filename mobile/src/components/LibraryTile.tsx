import { Image } from 'expo-image';
import { Check, Lamp, MapPin, Plus, UserRound, type LucideIcon } from 'lucide-react-native';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { color, radius, space } from '@/design/tokens';
import { pictureUri } from '@/local/media';
import type { Kind, LibraryItem } from '@/lib/library';
import { useLibrary } from '@/state/library';

import { ScalePressable } from './Pressable';
import { Text } from './Text';

export const KIND_ICON: Record<Kind, LucideIcon> = { person: UserRound, place: MapPin, object: Lamp };

export const TILE_WIDTH = 84;

type Props = {
  kind: Kind;
  name: string;
  /** Null for a part of the story nobody plays yet. */
  item: LibraryItem | null;
  hint?: string;
  /** Leave out where tiles open something instead of being picked. */
  selected?: boolean;
  disabled?: boolean;
  onPress: () => void;
  onLongPress?: () => void;
};

/** A person, place or object: its picture, or its kind's icon until it has one, with the name below. */
export function LibraryTile({ kind, name, item, hint, selected, disabled, onPress, onLongPress }: Props) {
  const drawing = useLibrary((s) => Boolean(item && s.drawing[item.id]));
  const Icon = KIND_ICON[kind];
  const pickable = selected !== undefined;
  return (
    <ScalePressable
      accessibilityRole={pickable ? 'checkbox' : 'button'}
      accessibilityLabel={item?.picture ? name : `${name}, no picture yet`}
      accessibilityHint={hint}
      accessibilityState={{ busy: drawing, disabled, ...(pickable ? { checked: selected } : {}) }}
      haptic={pickable ? 'selection' : 'light'}
      disabled={disabled}
      onPress={onPress}
      onLongPress={onLongPress}
      style={styles.tile}
    >
      <View style={[styles.picture, !item?.picture && styles.empty, selected && styles.selected]}>
        <ItemPicture item={item} />
        {drawing ? (
          <View style={styles.busy}>
            <ActivityIndicator color={color.accent} />
          </View>
        ) : !item?.picture ? (
          <Icon size={22} strokeWidth={1.8} color={color.textTertiary} />
        ) : null}
        {selected ? (
          <View style={styles.check}>
            <Check size={12} strokeWidth={3} color={color.textOnAccent} />
          </View>
        ) : null}
      </View>
      <Text variant="caption" tone={selected === false ? 'secondary' : 'primary'} numberOfLines={1} style={styles.name}>
        {name}
      </Text>
    </ScalePressable>
  );
}

/** The entry's picture filling its box. A drawn person's face is in the left half. */
export function ItemPicture({ item, whole }: { item: LibraryItem | null; whole?: boolean }) {
  if (!item?.picture) return null;
  return (
    <Image
      source={{ uri: pictureUri(item.picture) }}
      style={StyleSheet.absoluteFill}
      contentFit={whole ? 'contain' : 'cover'}
      contentPosition={item.drawn && item.kind === 'person' && !whole ? 'left' : 'center'}
      transition={150}
    />
  );
}

export function AddTile({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <ScalePressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={styles.tile}>
      <View style={[styles.picture, styles.empty]}>
        <Plus size={22} strokeWidth={2} color={color.text} />
      </View>
      <Text variant="caption" tone="secondary" numberOfLines={1} style={styles.name}>
        New
      </Text>
    </ScalePressable>
  );
}

const styles = StyleSheet.create({
  tile: { width: TILE_WIDTH, gap: space.xs },
  picture: {
    aspectRatio: 3 / 4,
    borderRadius: radius.md,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.surfaceRaised,
    borderWidth: 2,
    borderColor: 'transparent',
  },
  empty: { borderWidth: StyleSheet.hairlineWidth, borderColor: color.hairlineStrong },
  selected: { borderWidth: 2, borderColor: color.accent },
  busy: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', backgroundColor: color.scrim },
  check: {
    position: 'absolute',
    top: space.xs,
    right: space.xs,
    width: 20,
    height: 20,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.accent,
  },
  name: { textAlign: 'center' },
});
