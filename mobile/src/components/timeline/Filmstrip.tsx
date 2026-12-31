import { Image } from 'expo-image';
import { memo } from 'react';
import { StyleSheet, View } from 'react-native';

import { color } from '@/design/tokens';
import { useTile } from '@/local/useTile';

type Props = {
  mediaId: string;
  /** The stretch of the video shown, in seconds. */
  from: number;
  to: number;
  width: number;
  height: number;
};

/**
 * A run of stills across a stretch of video, made on the phone and cached:
 * one tile per frame-width, each showing the second under its left edge.
 */
export const Filmstrip = memo(function Filmstrip({ mediaId, from, to, width, height }: Props) {
  const tile = Math.max(24, Math.round((height * 16) / 9));
  const count = Math.max(1, Math.ceil(width / tile));
  const span = Math.max(0, to - from);
  return (
    <View style={[styles.row, { width, height }]} pointerEvents="none">
      {Array.from({ length: count }, (_, i) => (
        <Tile key={i} mediaId={mediaId} second={Math.floor(from + (span * i * tile) / Math.max(width, 1))} width={tile} height={height} />
      ))}
    </View>
  );
});

function Tile({ mediaId, second, width, height }: { mediaId: string; second: number; width: number; height: number }) {
  const uri = useTile(mediaId, second);
  return (
    <View style={[styles.tile, { width, height }]}>
      {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} contentFit="cover" transition={120} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', overflow: 'hidden' },
  tile: { backgroundColor: color.surfaceRaised, borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: 'rgba(0,0,0,0.35)' },
});
