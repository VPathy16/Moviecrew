import { Check, RotateCcw } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { color, gutter, radius, space } from '@/design/tokens';

import { IconButton } from '../IconButton';
import { Text } from '../Text';

type Props = { title: string; hint?: string; children: ReactNode; extra?: ReactNode; resettable?: boolean; onReset?: () => void; onClose: () => void };

/** The tools for one kind of edit, under its name, in place of the toolbar. */
export function PanelFrame({ title, hint, children, extra, resettable = false, onReset, onClose }: Props) {
  return (
    <View style={styles.panel}>
      <View style={styles.head}>
        <View style={styles.grow}>
          <Text variant="cardTitle">{title}</Text>
          {hint ? (
            <Text variant="caption" tone="secondary" numberOfLines={1}>
              {hint}
            </Text>
          ) : null}
        </View>
        {extra}
        {onReset ? <IconButton icon={RotateCcw} label={`Reset ${title.toLowerCase()}`} variant="plain" disabled={!resettable} onPress={onReset} /> : null}
        <IconButton icon={Check} label="Done" variant="accent" onPress={onClose} />
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { gap: space.sm, marginHorizontal: gutter / 2, padding: space.md, borderRadius: radius.xl, backgroundColor: color.ink },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.xs, minHeight: 46 },
  grow: { flex: 1 },
});
