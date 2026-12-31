import { Image, type ImageSource } from 'expo-image';
import { StyleSheet, Text as RNText, View } from 'react-native';

import { color, type Block } from '@/design/tokens';
import { pitchOf, posterLines, scriptOf } from '@/lib/lettering';

import { lettering } from './Text';

export type Art = {
  /** The leads cut out of their picture, or a whole frame of the film. */
  source: number | ImageSource;
  cut: boolean;
};

/** A line box tall enough for either phone to draw the letters whole, marks included. */
const leading = (words: string) => (scriptOf(words) === 'latin' ? 1.24 : 1.7);

function Line({ words, size, ink }: { words: string; size: number; ink: string }) {
  return (
    <RNText allowFontScaling={false} numberOfLines={1} adjustsFontSizeToFit style={[lettering(words), { fontSize: size, lineHeight: size * leading(words), color: ink, textAlign: 'center' }]}>
      {words}
    </RNText>
  );
}

/**
 * A film as a painted poster: a flat block with a sun, the title's first
 * line behind the leads and the rest across the black at their feet. A film
 * without cut-out leads shows a frame of itself in their place.
 */
export function Poster({ title, art, block, width, height }: { title: string; art: Art | null; block: Block; width: number; height: number }) {
  const { lines, size } = posterLines(title, { width: width - 20, height: height * 0.62, largest: width * 0.36, most: art ? 3 : 4 });
  const line = size * pitchOf(title);
  const above = art && lines.length > 1 ? lines.slice(0, 1) : [];
  const below = lines.slice(above.length);
  const floor = below.length ? Math.round(line * (below.length - (pitchOf(title) === 1 ? 0.28 : 0.05))) : 0;
  const sun = width * 0.76;
  const from = above.length ? line * (art?.cut ? 0.56 : 0.98) : 0;
  return (
    <View style={{ width, height, backgroundColor: block.fill, overflow: 'hidden' }} accessible accessibilityRole="header" accessibilityLabel={title}>
      <View style={[styles.sun, { width: sun, height: sun, borderRadius: sun / 2, left: (width - sun) / 2, top: height * 0.04, backgroundColor: block.sun }]} />
      {above.length ? (
        <View style={styles.line}>
          <Line words={above[0]!} size={size} ink={block.ink === color.ink ? color.cream : block.ink} />
        </View>
      ) : null}
      <View style={[styles.floor, { height: art ? floor + 2 : 0 }]} />
      {art ? (
        <Image
          source={art.source}
          style={{ position: 'absolute', left: 0, right: 0, top: from, bottom: Math.max(0, floor - 1) }}
          contentFit={art.cut ? 'contain' : 'cover'}
          contentPosition={art.cut ? 'bottom' : 'center'}
          transition={200}
        />
      ) : null}
      <View style={[styles.below, { bottom: size * 0.1 }]}>
        {below.map((words, i) => (
          <View key={words + i} style={{ marginVertical: (line - size * leading(words)) / 2 }}>
            <Line words={words} size={size} ink={color.cream} />
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  sun: { position: 'absolute' },
  line: { position: 'absolute', left: 0, right: 0, top: 0 },
  floor: { position: 'absolute', left: 0, right: 0, bottom: -2, backgroundColor: color.ink },
  below: { position: 'absolute', left: 0, right: 0, zIndex: 1 },
});
