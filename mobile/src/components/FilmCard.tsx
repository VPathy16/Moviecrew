import { Image } from 'expo-image';
import { StyleSheet, Text as RNText, View } from 'react-native';

import { radius, space, type Block } from '@/design/tokens';
import { pitchOf, posterLines } from '@/lib/lettering';

import type { Art } from './Poster';
import { ScalePressable } from './Pressable';
import { lettering } from './Text';

const HEIGHT = 116;

/** One of the earlier films: its colour, its title and whoever is in it. */
export function FilmCard({ title, art, block, width, onPress, onLongPress }: { title: string; art: Art | null; block: Block; width: number; onPress: () => void; onLongPress: () => void }) {
  const { lines, size } = posterLines(title, { width: width * (art ? 0.52 : 0.84), height: HEIGHT - 26, largest: 30, most: 3 });
  return (
    <ScalePressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint="Opens the film. Hold to delete it"
      onPress={onPress}
      onLongPress={onLongPress}
      style={[styles.card, { width, backgroundColor: block.fill }]}
    >
      {art ? (
        <Image
          source={art.source}
          style={[styles.art, art.cut ? { width: width * 0.62, top: space.md } : { width: width * 0.42, top: 0 }]}
          contentFit={art.cut ? 'contain' : 'cover'}
          contentPosition={art.cut ? 'bottom right' : 'center'}
          transition={200}
        />
      ) : null}
      <View style={styles.title}>
        {lines.map((words, i) => (
          <RNText key={words + i} allowFontScaling={false} numberOfLines={1} style={[lettering(words), { fontSize: size, lineHeight: size * (pitchOf(words) + 0.2), color: block.ink }]}>
            {words}
          </RNText>
        ))}
      </View>
    </ScalePressable>
  );
}

const styles = StyleSheet.create({
  card: { height: HEIGHT, borderRadius: radius.lg, overflow: 'hidden' },
  art: { position: 'absolute', right: 0, bottom: 0 },
  title: { position: 'absolute', left: space.md, bottom: space.sm },
});
