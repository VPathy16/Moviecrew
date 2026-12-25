import { Check, X } from 'lucide-react-native';
import { Modal, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { color, gutter, radius, space } from '@/design/tokens';

import { IconButton } from './IconButton';
import { ScalePressable } from './Pressable';
import { Text } from './Text';

export type Pick<T> = { value: T; label: string; detail?: string };

type Props<T> = { title: string; options: readonly Pick<T>[]; value: T; onPick: (value: T) => void; onClose: () => void };

/** One choice from a short list, over the screen that asked. Choosing closes it. */
export function PickSheet<T extends string | number>({ title, options, value, onPick, onClose }: Props<T>) {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  return (
    <Modal transparent animationType="slide" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <Pressable style={styles.away} accessibilityLabel="Close" onPress={onClose} />
      <View style={[styles.sheet, { maxHeight: height * 0.75, paddingBottom: insets.bottom + space.md }]} accessibilityViewIsModal>
        <View style={styles.head}>
          <Text variant="cardTitle" accessibilityRole="header">
            {title}
          </Text>
          <IconButton icon={X} label="Close" onPress={onClose} />
        </View>
        <ScrollView contentContainerStyle={styles.list}>
          {options.map((o) => (
            <ScalePressable
              key={String(o.value)}
              accessibilityRole="radio"
              accessibilityLabel={o.detail ? `${o.label}. ${o.detail}` : o.label}
              accessibilityState={{ checked: o.value === value }}
              haptic="selection"
              onPress={() => {
                onPick(o.value);
                onClose();
              }}
              style={[styles.option, o.value === value && styles.on]}
            >
              <View style={styles.words}>
                <Text variant="headline" tone={o.value === value ? 'onAccent' : 'primary'}>
                  {o.label}
                </Text>
                {o.detail ? (
                  <Text variant="caption" tone={o.value === value ? 'onAccent' : 'secondary'}>
                    {o.detail}
                  </Text>
                ) : null}
              </View>
              {o.value === value ? <Check size={20} strokeWidth={2.6} color={color.textOnAccent} /> : null}
            </ScalePressable>
          ))}
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  away: { flex: 1, backgroundColor: color.scrim },
  sheet: { backgroundColor: color.bg, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, paddingTop: space.lg },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: gutter, paddingBottom: space.md },
  list: { paddingHorizontal: gutter, gap: space.sm },
  option: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56, paddingHorizontal: space.lg, paddingVertical: space.md, borderRadius: radius.md, backgroundColor: color.surface },
  on: { backgroundColor: color.accent },
  words: { flex: 1, gap: space.xxs },
});
