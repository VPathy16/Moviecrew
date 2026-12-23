import { StyleSheet, View } from 'react-native';

import { color, radius, space } from '@/design/tokens';

import { Text } from './Text';

export function Chip({ label, tone = 'neutral' }: { label: string; tone?: 'neutral' | 'accent' }) {
  const accent = tone === 'accent';
  return (
    <View style={[styles.chip, accent && styles.accent]}>
      <Text variant="caption" tone={accent ? 'accent' : 'secondary'} style={styles.text}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    paddingHorizontal: space.md,
    paddingVertical: space.xs,
    borderRadius: radius.pill,
    backgroundColor: color.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairline,
  },
  accent: { backgroundColor: color.accentSoft, borderColor: 'transparent' },
  text: { fontFamily: 'Inter_500Medium' },
});
