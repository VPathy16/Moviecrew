import { Minus, Plus } from 'lucide-react-native';
import { StyleSheet, View } from 'react-native';

import { space } from '@/design/tokens';

import { IconButton } from './IconButton';
import { Text } from './Text';

type Props = { value: number; min: number; max: number; step?: number; unit: string; label: string; onChange: (v: number) => void };

export function Stepper({ value, min, max, step = 1, unit, label, onChange }: Props) {
  return (
    <View
      style={styles.row}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ min, max, now: value, text: `${value} ${unit}` }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === 'increment') onChange(Math.min(max, value + step));
        if (e.nativeEvent.actionName === 'decrement') onChange(Math.max(min, value - step));
      }}
    >
      <IconButton icon={Minus} label={`Shorter ${label}`} disabled={value <= min} onPress={() => onChange(Math.max(min, value - step))} />
      <View style={styles.value}>
        <Text variant="title">{value}</Text>
        <Text variant="caption" tone="secondary">
          {unit}
        </Text>
      </View>
      <IconButton icon={Plus} label={`Longer ${label}`} disabled={value >= max} onPress={() => onChange(Math.min(max, value + step))} />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  value: { alignItems: 'center', gap: space.xxs, minWidth: 88 },
});
