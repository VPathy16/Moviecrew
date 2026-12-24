import { router } from 'expo-router';
import { X } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { gutter, space } from '@/design/tokens';

import { IconButton } from './IconButton';
import { Text } from './Text';

/** Title and a close icon for a bottom sheet; Android sheets draw no native header. */
export function SheetHeader({ title, subtitle, action }: { title: string; subtitle?: string; action?: ReactNode }) {
  return (
    <View style={styles.row}>
      <View style={{ flex: 1, gap: space.xxs }}>
        <Text variant="cardTitle" accessibilityRole="header">
          {title}
        </Text>
        {subtitle ? (
          <Text variant="caption" tone="secondary">
            {subtitle}
          </Text>
        ) : null}
      </View>
      {action}
      <IconButton icon={X} label="Close" onPress={() => router.back()} />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, paddingHorizontal: gutter, paddingTop: space.xl, paddingBottom: space.lg },
});
