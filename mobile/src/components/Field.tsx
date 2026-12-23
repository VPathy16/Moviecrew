import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { color, radius, space } from '@/design/tokens';

import { Text } from './Text';

/** A labelled group on a surface card. */
export function Field({ label, aside, children }: { label: string; aside?: string; children: ReactNode }) {
  return (
    <View style={styles.field}>
      <View style={styles.head}>
        <Text variant="label" tone="tertiary" caps>
          {label}
        </Text>
        {aside ? (
          <Text variant="caption" tone="tertiary">
            {aside}
          </Text>
        ) : null}
      </View>
      <View style={styles.card}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: space.sm },
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' },
  card: {
    backgroundColor: color.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairline,
    padding: space.lg,
  },
});
