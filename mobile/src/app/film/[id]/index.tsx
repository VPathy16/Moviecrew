import { router, useLocalSearchParams } from 'expo-router';
import { ArrowRight, Check, ChevronLeft } from 'lucide-react-native';
import { ActivityIndicator, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { usePlan } from '@/api/queries';
import { planStages } from '@/api/schema';
import { Button } from '@/components/Button';
import { IconButton } from '@/components/IconButton';
import { Text } from '@/components/Text';
import { color, gutter, radius, space } from '@/design/tokens';

const STAGE_LABELS: Record<string, string> = {
  director: 'Director sets the vision',
  writer: 'Writer breaks the story into scenes',
  designer: 'Designer creates cast and locations',
  cinematography: 'Cinematographer plans the shots',
  editor: 'Editor orders the cut',
  prompting: 'Prompt artist writes each shot',
};

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

export default function FilmScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const plan = usePlan(id);
  const status = plan.data?.status;
  const current = planStages.indexOf((plan.data?.stage ?? 'director') as (typeof planStages)[number]);

  return (
    <View style={styles.root}>
      <View style={[styles.header, { paddingTop: insets.top + space.sm }]}>
        <IconButton icon={ChevronLeft} label="Back" onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} />
      </View>
      <ScrollView contentContainerStyle={{ paddingHorizontal: gutter, paddingBottom: insets.bottom + space.huge, gap: space.xxl }}>
        <View style={{ gap: space.sm }}>
          <Text variant="label" tone="accent" caps>
            {status === 'complete' ? 'Plan ready' : status === 'failed' ? 'Planning stopped' : 'Your crew is working'}
          </Text>
          <Text variant="title" accessibilityRole="header">
            {plan.data?.title || (plan.isLoading ? 'Setting up…' : 'Untitled film')}
          </Text>
          {plan.data?.logline ? (
            <Text variant="body" tone="secondary">
              {plan.data.logline}
            </Text>
          ) : null}
        </View>

        <View style={styles.card} accessibilityLabel="Planning progress">
          {planStages
            .filter((s) => s !== 'complete')
            .map((stage, i) => {
              const done = status === 'complete' || i < current;
              const active = status !== 'failed' && status !== 'complete' && i === Math.max(current, 0);
              return (
                <View key={stage} style={[styles.stage, i > 0 && styles.stageBorder]}>
                  <View style={[styles.dot, done && styles.dotDone]}>
                    {done ? (
                      <Check size={12} strokeWidth={3} color={color.textOnAccent} />
                    ) : active ? (
                      <ActivityIndicator size="small" color={color.accent} />
                    ) : null}
                  </View>
                  <Text variant="body" tone={done || active ? 'primary' : 'tertiary'}>
                    {STAGE_LABELS[stage]}
                  </Text>
                </View>
              );
            })}
        </View>

        {status === 'failed' ? (
          <View style={styles.error} accessibilityRole="alert">
            <Text variant="bodyStrong" style={{ color: color.danger }}>
              The crew stopped
            </Text>
            <Text variant="caption" tone="secondary">
              {plan.data?.error ?? 'Something went wrong while planning.'}
            </Text>
          </View>
        ) : null}

        {plan.isError ? (
          <Text variant="caption" tone="secondary">
            Can’t reach the studio. Progress will update when the connection is back.
          </Text>
        ) : null}

        {status === 'complete' ? (
          <View style={styles.ready}>
            <Text variant="body" tone="secondary">
              {count(plan.data?.scene_count ?? 0, 'scene')} and {count(plan.data?.shot_count ?? 0, 'shot')} are planned. Generate the opening shot
              on the timeline, then extend it shot by shot.
            </Text>
            <Button
              title="Open timeline"
              trailingIcon={ArrowRight}
              onPress={() => router.push({ pathname: '/film/[id]/timeline', params: { id } })}
            />
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg },
  header: { paddingHorizontal: gutter, paddingBottom: space.md },
  card: {
    backgroundColor: color.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairline,
    paddingHorizontal: space.lg,
  },
  stage: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.md },
  stageBorder: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.hairline },
  dot: {
    width: 22,
    height: 22,
    borderRadius: radius.pill,
    borderWidth: 1.5,
    borderColor: color.hairlineStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dotDone: { backgroundColor: color.accent, borderColor: color.accent },
  ready: { gap: space.lg },
  error: { padding: space.lg, borderRadius: radius.lg, backgroundColor: 'rgba(255,90,95,0.10)', gap: space.xs },
});
