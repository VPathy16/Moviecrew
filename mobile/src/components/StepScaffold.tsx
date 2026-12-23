import { BlurView } from 'expo-blur';
import { router } from 'expo-router';
import { ChevronLeft, X } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { color, gutter, motion, radius, space } from '@/design/tokens';

import { IconButton } from './IconButton';
import { Text } from './Text';

type Props = {
  step: number;
  steps: number;
  eyebrow: string;
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer: ReactNode;
  onClose: () => void;
};

/**
 * The frame of every new-film step: back and close as icon buttons, a
 * segmented progress bar, a serif title, scrolling content and a footer that
 * floats over it on a blurred bar.
 */
export function StepScaffold({ step, steps, eyebrow, title, subtitle, children, footer, onClose }: Props) {
  const insets = useSafeAreaInsets();
  const footerHeight = 54 + space.lg * 2 + insets.bottom;

  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[styles.header, { paddingTop: insets.top + space.sm }]}>
        {step > 1 ? (
          <IconButton icon={ChevronLeft} label="Back" onPress={() => router.back()} />
        ) : (
          <View style={styles.headerSpacer} />
        )}
        <View
          style={styles.progress}
          accessibilityRole="progressbar"
          accessibilityLabel={`Step ${step} of ${steps}`}
          accessibilityValue={{ min: 1, max: steps, now: step }}
        >
          {Array.from({ length: steps }, (_, i) => (
            <View key={i} style={[styles.segment, i < step && styles.segmentDone]} />
          ))}
        </View>
        <IconButton icon={X} label="Close" onPress={onClose} />
      </View>

      <ScrollView
        contentContainerStyle={{ paddingHorizontal: gutter, paddingBottom: footerHeight + space.xxl }}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <Animated.View entering={FadeInDown.springify().damping(motion.enter.damping).stiffness(motion.enter.stiffness)} style={styles.intro}>
          <Text variant="label" tone="accent" caps>
            {eyebrow}
          </Text>
          <Text variant="title" accessibilityRole="header">
            {title}
          </Text>
          {subtitle ? (
            <Text variant="body" tone="secondary">
              {subtitle}
            </Text>
          ) : null}
        </Animated.View>
        {children}
      </ScrollView>

      <BlurView intensity={40} tint="dark" style={[styles.footer, { paddingBottom: insets.bottom + space.lg }]}>
        {footer}
      </BlurView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.lg, paddingHorizontal: gutter, paddingBottom: space.md },
  headerSpacer: { width: 40 },
  progress: { flex: 1, flexDirection: 'row', gap: space.xs },
  segment: { flex: 1, height: 3, borderRadius: radius.pill, backgroundColor: color.hairlineStrong },
  segmentDone: { backgroundColor: color.accent },
  intro: { gap: space.sm, paddingTop: space.md, paddingBottom: space.xxl },
  footer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: gutter,
    paddingTop: space.lg,
    backgroundColor: color.scrim,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.hairline,
  },
});
