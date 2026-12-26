import { StyleSheet } from 'react-native';

import { color, radius, space } from '@/design/tokens';

import { ScalePressable } from './Pressable';
import { Text } from './Text';

/** One pill of a set you pick one from. */
export function Choice({ label, detail, on, onPress }: { label: string; detail?: string; on: boolean; onPress: () => void }) {
  return (
    <ScalePressable
      accessibilityRole="radio"
      accessibilityLabel={detail ? `${label}, ${detail}` : label}
      accessibilityState={{ selected: on, checked: on }}
      haptic="selection"
      onPress={onPress}
      style={[styles.pill, on && styles.on]}
    >
      <Text variant="bodyStrong" tone={on ? 'onAccent' : 'primary'} numberOfLines={1}>
        {label}
      </Text>
      {detail ? (
        <Text variant="caption" tone={on ? 'onAccent' : 'secondary'} numberOfLines={1}>
          {detail}
        </Text>
      ) : null}
    </ScalePressable>
  );
}

const styles = StyleSheet.create({
  pill: { minHeight: 46, paddingHorizontal: space.lg, paddingVertical: space.sm, justifyContent: 'center', borderRadius: radius.md, backgroundColor: color.surfaceRaised },
  on: { backgroundColor: color.accent },
});
