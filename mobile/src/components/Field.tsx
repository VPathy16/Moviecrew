import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { color, radius, space } from '@/design/tokens';

import { Text } from './Text';

/** A labelled group. `bare` leaves out the card, for rows of choices that bring their own shapes. */
export function Field({ label, aside, bare, children }: { label: string; aside?: string; bare?: boolean; children: ReactNode }) {
  return (
    <View style={styles.field}>
      <View style={styles.head}>
        <Text variant="label">{label}</Text>
        {aside ? (
          <Text variant="caption" tone="secondary">
            {aside}
          </Text>
        ) : null}
      </View>
      {bare ? children : <View style={styles.card}>{children}</View>}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: space.sm },
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' },
  card: { backgroundColor: color.surface, borderRadius: radius.lg, padding: space.lg },
});
