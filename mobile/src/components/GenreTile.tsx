import { LinearGradient } from 'expo-linear-gradient';
import { StyleSheet, View } from 'react-native';

import type { Genre } from '@/api/schema';
import { color, space } from '@/design/tokens';

import { SelectableCard } from './SelectableCard';
import { Text } from './Text';

/** A poster-shaped genre tile: the genre's own light falling across a dark card. */
export function GenreTile({ genre, selected, onPress }: { genre: Genre; selected: boolean; onPress: () => void }) {
  const [light, deep] = genre.palette;
  return (
    <SelectableCard selected={selected} onPress={onPress} label={genre.label} hint={genre.tagline} style={styles.tile}>
      <LinearGradient
        colors={[`${light}66`, `${deep}E6`, color.surface]}
        locations={[0, 0.5, 1]}
        start={{ x: 0.2, y: 0 }}
        end={{ x: 0.5, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
      <View style={styles.body}>
        <Text variant="cardTitle">{genre.label}</Text>
        <Text variant="caption" tone="secondary" numberOfLines={2}>
          {genre.tagline}
        </Text>
      </View>
    </SelectableCard>
  );
}

const styles = StyleSheet.create({
  tile: { flex: 1, aspectRatio: 0.82 },
  body: { flex: 1, justifyContent: 'flex-end', padding: space.lg, gap: space.xs },
});
