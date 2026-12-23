import { ScrollView, StyleSheet } from 'react-native';

import { color, radius, space } from '@/design/tokens';

import { ScalePressable } from './Pressable';
import { Text } from './Text';

type Props<T extends string | number> = {
  options: readonly { value: T; label: string }[];
  value: T | null;
  onChange: (value: T) => void;
  label: string;
};

/** A row of pill choices, scrolling sideways when it runs past the screen. */
export function ChoiceRow<T extends string | number>({ options, value, onChange, label }: Props<T>) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row} accessibilityRole="radiogroup" accessibilityLabel={label}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <ScalePressable
            key={String(o.value)}
            accessibilityRole="radio"
            accessibilityState={{ selected: on, checked: on }}
            haptic="selection"
            onPress={() => onChange(o.value)}
            style={[styles.pill, on && styles.on]}
          >
            <Text variant="bodyStrong" tone={on ? 'onAccent' : 'secondary'} numberOfLines={1}>
              {o.label}
            </Text>
          </ScalePressable>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  row: { gap: space.sm },
  pill: {
    paddingHorizontal: space.lg,
    height: 40,
    justifyContent: 'center',
    borderRadius: radius.pill,
    backgroundColor: color.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairline,
  },
  on: { backgroundColor: color.accent, borderColor: color.accent },
});
