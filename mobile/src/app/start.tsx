import { Image } from 'expo-image';
import { router } from 'expo-router';
import { ArrowRight, PenLine, Scissors, X, type LucideIcon } from 'lucide-react-native';
import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useCatalogue, useCreateFilm } from '@/api/queries';
import { IconButton } from '@/components/IconButton';
import { ScalePressable } from '@/components/Pressable';
import { Text } from '@/components/Text';
import { blocks, color, gutter, radius, space, type Block } from '@/design/tokens';
import { LOOKS } from '@/lib/looks';

/** The two ways into a film: have a story written, or go straight to the timeline with no story at all. */
export default function Start() {
  const insets = useSafeAreaInsets();
  const { data } = useCatalogue();
  const create = useCreateFilm();
  const [error, setError] = useState<string | null>(null);

  const cut = () => {
    if (!data || create.isPending) return;
    setError(null);
    const [genre, format, director] = [data.genres[0], data.formats[0], data.director_styles.find((d) => d.id === 'quiet-realism') ?? data.director_styles[0]];
    if (!genre || !format || !director) return;
    create.mutate(
      // No idea means no story. The first clip gives the film its shape.
      { title: '', logline: '', genre: genre.id, format: format.id, director: director.id, language: 'English', minutes: 1, aspect_ratio: '16:9' },
      {
        onSuccess: (film) => router.replace({ pathname: '/film/[id]/timeline', params: { id: film.id } }),
        onError: (e) => setError(e.message || 'The film couldn’t be saved on this phone.'),
      },
    );
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top + space.sm }]}>
      <View style={styles.header}>
        <IconButton icon={X} label="Close" onPress={() => router.back()} />
      </View>
      <ScrollView contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + space.lg }]} showsVerticalScrollIndicator={false}>
        <Text variant="hero" accessibilityRole="header">
          How do you want to start?
        </Text>
        <Way icon={PenLine} block={blocks[2]} picture={LOOKS['golden-romance']!} from="28%" title="Write me a story" detail="Say what it’s about. You get the story, the cast and a picture of every shot, then film the ones you like." onPress={() => router.replace('/new')} />
        <Way icon={Scissors} block={blocks[0]} picture={LOOKS['masala-mass']!} from="12%" title="Straight to the timeline" detail="No story. Bring your own videos, replace who is in them, copy a movement or describe one shot at a time." onPress={cut} />
        {error ? (
          <Text variant="caption" tone="danger" accessibilityRole="alert">
            {error}
          </Text>
        ) : null}
      </ScrollView>
    </View>
  );
}

/** `from` is how far down its picture is cropped, to keep the face in. */
function Way({ icon: Icon, block, picture, from, title, detail, onPress }: { icon: LucideIcon; block: Block; picture: number; from: `${number}%`; title: string; detail: string; onPress: () => void }) {
  return (
    <ScalePressable accessibilityRole="button" accessibilityLabel={`${title}. ${detail}`} haptic="medium" onPress={onPress} style={[styles.way, { backgroundColor: block.fill }]}>
      <Image source={picture} style={styles.picture} contentFit="cover" contentPosition={{ top: from }} />
      <View style={styles.words}>
        <View style={styles.title}>
          <Icon size={24} strokeWidth={2.4} color={block.ink} />
          <Text variant="title" style={[styles.grow, { color: block.ink }]}>
            {title}
          </Text>
          <ArrowRight size={26} strokeWidth={2.6} color={block.ink} />
        </View>
        <Text variant="body" style={{ color: block.ink }}>
          {detail}
        </Text>
      </View>
    </ScalePressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg },
  header: { flexDirection: 'row', paddingHorizontal: gutter, paddingBottom: space.sm },
  body: { flexGrow: 1, paddingHorizontal: gutter, gap: space.lg },
  way: { flexGrow: 1, minHeight: 250, borderRadius: radius.xl, overflow: 'hidden' },
  picture: { flex: 1, minHeight: 110 },
  words: { padding: space.lg, gap: space.sm },
  title: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  grow: { flex: 1 },
});
