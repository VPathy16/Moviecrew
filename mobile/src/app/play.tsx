import { useVideoPlayer, VideoView } from 'expo-video';
import { router, useLocalSearchParams } from 'expo-router';
import { Play, X } from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useSequence } from '@/api/timeline';
import { IconButton } from '@/components/IconButton';
import { Preview } from '@/components/timeline/Preview';
import { SAMPLE } from '@/lib/looks';
import { clipStarts } from '@/lib/timeline';

/** A film on the whole screen, on its side when it is wide. Without an id it plays the sample. */
export default function PlayScreen() {
  const { id, from } = useLocalSearchParams<{ id?: string; from?: string }>();
  return id ? <Film id={id} from={Number(from) || 0} /> : <Sample />;
}

function Stage({ wide, playing, onToggle, children }: { wide: boolean; playing: boolean; onToggle: () => void; children: React.ReactNode }) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  // The app stays upright, so a wide film is turned instead: the phone's top is the picture's left.
  const turned = wide && height > width;
  const box = turned
    ? { width: height, height: width, left: (width - height) / 2, top: (height - width) / 2, transform: [{ rotate: '90deg' }] }
    : { width, height, left: 0, top: 0 };
  const edge = turned ? { left: insets.top + 12, top: 16 } : { left: 16, top: insets.top + 8 };
  return (
    <View style={styles.root}>
      <View style={[styles.box, box]}>
        <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel={playing ? 'Pause' : 'Play'} onPress={onToggle}>
          <View style={styles.fill} pointerEvents="none">
            {children}
          </View>
        </Pressable>
        {playing ? null : (
            <View style={styles.middle} pointerEvents="box-none">
              <IconButton icon={Play} label="Play" solid variant="accent" size="lg" onPress={onToggle} />
            </View>
        )}
        <View style={[styles.close, edge]}>
          <IconButton icon={X} label="Close" variant="ink" onPress={() => router.back()} />
        </View>
      </View>
    </View>
  );
}

function Film({ id, from }: { id: string; from: number }) {
  const sequence = useSequence(id).data?.sequence;
  const [frame, setFrame] = useState(from);
  const [playing, setPlaying] = useState(true);
  if (!sequence) return <View style={styles.root} />;
  const [w = 16, h = 9] = sequence.canvas.aspect_ratio.split(':').map(Number);
  const toggle = () => {
    if (!playing && frame >= clipStarts(sequence.primary).total) setFrame(0);
    setPlaying(!playing);
  };
  return (
    <Stage wide={w > h} playing={playing} onToggle={toggle}>
      <Preview sequence={sequence} frame={frame} playing={playing} onFrame={setFrame} onEnded={() => setPlaying(false)} />
    </Stage>
  );
}

function Sample() {
  const [playing, setPlaying] = useState(true);
  const player = useVideoPlayer(SAMPLE.film, (p) => {
    p.loop = true;
    p.play();
  });
  const toggle = () => {
    if (playing) player.pause();
    else player.play();
    setPlaying(!playing);
  };
  return (
    <Stage wide playing={playing} onToggle={toggle}>
      <VideoView player={player} style={StyleSheet.absoluteFill} contentFit="contain" nativeControls={false} />
    </Stage>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  box: { position: 'absolute' },
  fill: { flex: 1 },
  middle: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  close: { position: 'absolute' },
});
