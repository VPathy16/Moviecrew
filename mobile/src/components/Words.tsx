import { useEffect, useRef, useState } from 'react';
import { StyleSheet, TextInput } from 'react-native';

import { color, font } from '@/design/tokens';

import { Field } from './Field';

/** Text that saves itself shortly after the last keystroke, and when it closes. */
export function Words({ label, value, placeholder, onSave }: { label: string; value: string; placeholder?: string; onSave: (text: string) => Promise<unknown> }) {
  const [text, setText] = useState(value);
  const unsaved = useRef<{ timer: ReturnType<typeof setTimeout>; save: () => void } | null>(null);

  useEffect(
    () => () => {
      if (!unsaved.current) return;
      clearTimeout(unsaved.current.timer);
      unsaved.current.save();
    },
    [],
  );

  const change = (next: string) => {
    setText(next);
    if (unsaved.current) clearTimeout(unsaved.current.timer);
    const save = () => {
      unsaved.current = null;
      // The shot can be gone if the scene was rewritten meanwhile; there is nothing left to save then.
      onSave(next).catch(() => undefined);
    };
    unsaved.current = { save, timer: setTimeout(save, 400) };
  };

  return (
    <Field label={label}>
      <TextInput
        value={text}
        onChangeText={change}
        multiline
        placeholder={placeholder}
        placeholderTextColor={color.textTertiary}
        selectionColor={color.accent}
        textAlignVertical="top"
        accessibilityLabel={label}
        style={styles.input}
      />
    </Field>
  );
}

const styles = StyleSheet.create({
  input: { color: color.text, fontFamily: font.regular, fontSize: 16, lineHeight: 22, padding: 0 },
});
