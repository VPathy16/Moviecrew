import { Image } from 'expo-image';
import { router } from 'expo-router';
import { Clapperboard, Plus, RotateCw } from 'lucide-react-native';
import { FlatList, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { apiUrl } from '@/api/client';
import { useProjects } from '@/api/queries';
import type { ProjectSummary } from '@/api/schema';
import { Button } from '@/components/Button';
import { IconButton } from '@/components/IconButton';
import { ScalePressable } from '@/components/Pressable';
import { Text } from '@/components/Text';
import { color, gutter, radius, space } from '@/design/tokens';

function FilmCard({ film }: { film: ProjectSummary }) {
  const { width } = useWindowDimensions();
  // Two posters a row; a lone poster keeps its column width instead of stretching.
  const cardWidth = (Math.min(width, 640) - gutter * 2 - space.md) / 2;
  const title = film.title?.trim() || 'Untitled film';
  return (
    <ScalePressable
      accessibilityRole="button"
      accessibilityLabel={title}
      onPress={() => router.push({ pathname: '/film/[id]', params: { id: film.id } })}
      style={[styles.film, { width: cardWidth }]}
    >
      <View style={styles.poster}>
        {film.thumbnail_url ? (
          <Image source={{ uri: apiUrl(film.thumbnail_url) }} style={StyleSheet.absoluteFill} contentFit="cover" transition={200} />
        ) : (
          <Clapperboard size={28} color={color.textTertiary} strokeWidth={1.5} />
        )}
      </View>
      <Text variant="bodyStrong" numberOfLines={1}>
        {title}
      </Text>
    </ScalePressable>
  );
}

export default function Home() {
  const insets = useSafeAreaInsets();
  const projects = useProjects();
  const films = projects.data ?? [];
  const startNew = () => router.push('/new');

  const header = (
    <View style={[styles.header, { paddingTop: insets.top + space.lg }]}>
      <View style={styles.titleRow}>
        <Text variant="hero" accessibilityRole="header">
          Your films
        </Text>
        {films.length > 0 ? <IconButton icon={Plus} label="New film" variant="accent" onPress={startNew} /> : null}
      </View>
      {projects.isError ? (
        <View style={styles.notice} accessibilityRole="alert">
          <View style={{ flex: 1, gap: space.xxs }}>
            <Text variant="bodyStrong">Can’t reach the studio</Text>
            <Text variant="caption" tone="secondary">
              Your films will appear when the connection is back.
            </Text>
          </View>
          <IconButton icon={RotateCw} label="Try again" onPress={() => void projects.refetch()} />
        </View>
      ) : null}
    </View>
  );

  if (!projects.isLoading && films.length === 0) {
    return (
      <View style={styles.root}>
        {header}
        <Animated.View entering={FadeInDown.delay(80)} style={styles.empty}>
          <Text variant="label" tone="accent" caps>
            MovieCrew
          </Text>
          <Text variant="title" style={styles.emptyTitle}>
            Pick a genre, a director and a cast.{'\n'}Your crew handles the rest.
          </Text>
          <Text variant="body" tone="secondary" style={styles.emptyBody}>
            Every film starts as one shot on the timeline. Extend it before and after until the story is told.
          </Text>
          <View style={styles.emptyAction}>
            <Button title="Start your first film" icon={Plus} onPress={startNew} />
          </View>
        </Animated.View>
      </View>
    );
  }

  return (
    <FlatList
      style={styles.root}
      data={films}
      keyExtractor={(f) => f.id}
      numColumns={2}
      ListHeaderComponent={header}
      columnWrapperStyle={styles.column}
      contentContainerStyle={{ paddingBottom: insets.bottom + space.huge, gap: space.xl }}
      renderItem={({ item }) => <FilmCard film={item} />}
      refreshing={projects.isRefetching}
      onRefresh={() => void projects.refetch()}
    />
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg },
  header: { paddingHorizontal: gutter, gap: space.lg, paddingBottom: space.sm },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    padding: space.lg,
    borderRadius: radius.lg,
    backgroundColor: color.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairline,
  },
  column: { gap: space.md, paddingHorizontal: gutter },
  film: { gap: space.sm },
  poster: {
    aspectRatio: 2 / 3,
    borderRadius: radius.md,
    backgroundColor: color.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairline,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  empty: { flex: 1, justifyContent: 'center', paddingHorizontal: gutter, gap: space.lg, paddingBottom: space.huge },
  emptyTitle: { maxWidth: 340 },
  emptyBody: { maxWidth: 340 },
  emptyAction: { paddingTop: space.md, alignSelf: 'flex-start' },
});
