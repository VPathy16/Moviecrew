import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { Pressable, StyleSheet, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';

import { color } from '@/design/tokens';
import { settle, type Placed } from '@/lib/edits';
import { poseAt, TITLE_FRAME, titleKeys, type Title } from '@/lib/layers';
import { titleKey, titlePicture } from '@/local/titles';

import { Guides } from './Guides';
import { useFingers } from './useFingers';

type Props = {
  title: Title;
  /** The film's length in frames. */
  total: number;
  aspectRatio: string;
  stage: { width: number; height: number };
  clock: SharedValue<number>;
  /** Its tools are open: it stays in view, and fingers anywhere on the picture move it. */
  editing: boolean;
  onChange?: (title: Title) => void;
  onOpen?: () => void;
};

/** Words over the film, as the picture the saved film will carry. */
export function TitleLayer({ title, total, aspectRatio, stage, clock, editing, onChange, onOpen }: Props) {
  const { width, height } = stage;
  const { data: picture } = useQuery({
    queryKey: ['title', titleKey(title, aspectRatio)],
    queryFn: () => titlePicture(title, aspectRatio),
    enabled: Boolean(title.text.trim()),
    placeholderData: keepPreviousData,
  });
  const { gesture, loose, touching } = useFingers({ value: title, stage, fingers: 1, onDone: editing ? onChange : undefined });
  const keys = titleKeys(title, total);
  const unit = Math.min(width, height) / TITLE_FRAME;
  const size = { width: (picture?.width ?? 0) * unit, height: (picture?.height ?? 0) * unit };

  const placed = useAnimatedStyle(() => {
    const t = settle(loose.get());
    const pose = poseAt(keys, clock.get());
    return {
      opacity: editing ? 1 : (pose?.opacity ?? 0),
      transform: [{ translateX: t.x * width }, { translateY: t.y * height }, { rotate: `${t.angle}deg` }, { scale: t.scale }],
    };
  });

  if (!picture || !title.text.trim()) return null;
  const words = (
    <Animated.View style={[styles.title, size, { left: (width - size.width) / 2, top: (height - size.height) / 2 }, placed]}>
      <Pressable style={styles.fill} disabled={editing || !onOpen} onPress={onOpen} accessibilityRole="button" accessibilityLabel={`Title: ${title.text}`} accessibilityHint="Opens its tools">
        <Image source={picture.uri} contentFit="fill" style={styles.fill} />
        {editing ? <View style={styles.edge} /> : null}
      </Pressable>
    </Animated.View>
  );
  if (!editing) return words;
  return (
    <GestureDetector gesture={gesture}>
      <View style={styles.stage} collapsable={false}>
        {words}
        <Guides stage={stage} loose={loose as unknown as SharedValue<Placed>} touching={touching} />
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  stage: { ...StyleSheet.absoluteFill, overflow: 'hidden' },
  title: { position: 'absolute' },
  fill: { flex: 1 },
  edge: { ...StyleSheet.absoluteFill, borderWidth: 2, borderColor: color.accent, borderStyle: 'dashed' },
});
