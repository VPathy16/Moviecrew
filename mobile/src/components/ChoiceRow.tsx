import { ScrollView } from 'react-native';

import { space } from '@/design/tokens';

import { Choice } from './Choice';

type Props<T extends string | number> = {
  options: readonly { value: T; label: string }[];
  value: T | null;
  onChange: (value: T) => void;
  label: string;
};

/** A row of pill choices, scrolling sideways when it runs past the screen. */
export function ChoiceRow<T extends string | number>({ options, value, onChange, label }: Props<T>) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space.sm }} accessibilityRole="radiogroup" accessibilityLabel={label}>
      {options.map((o) => (
        <Choice key={String(o.value)} label={o.label} on={o.value === value} onPress={() => onChange(o.value)} />
      ))}
    </ScrollView>
  );
}
