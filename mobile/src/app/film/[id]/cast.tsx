import { useLocalSearchParams } from 'expo-router';
import { Camera, Images, Paintbrush, Replace } from 'lucide-react-native';
import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useFilm, useStory } from '@/api/timeline';
import { Button } from '@/components/Button';
import { Field } from '@/components/Field';
import { IconButton } from '@/components/IconButton';
import { ItemEditor } from '@/components/ItemEditor';
import { LibraryTile } from '@/components/LibraryTile';
import { SheetHeader } from '@/components/SheetHeader';
import { Text } from '@/components/Text';
import { gutter, space } from '@/design/tokens';
import { changeCast } from '@/local/films';
import { addItem, addPart, draw, photograph, removeItem } from '@/local/library';
import type { From } from '@/local/pick';
import { castItems, nameOf, type Kind } from '@/lib/library';
import { usd } from '@/lib/pricing';
import { storyParts } from '@/lib/story';
import { PICTURE_USD } from '@/providers/openrouter';
import { useLibrary } from '@/state/library';

const FROM_LIBRARY: Record<Kind, string> = { person: 'Or cast someone you have', place: 'Or use a place you have', object: 'Or use an object you have' };

/** Who plays one part of the story: draw them as Claude described, bring a photo, or pick from the library. */
export default function CastSheet() {
  const { id, part: ref } = useLocalSearchParams<{ id: string; part: string }>();
  const insets = useSafeAreaInsets();
  const film = useFilm(id).data;
  const story = useStory(id).data;
  const library = useLibrary((s) => s.items);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<From | null>(null);

  const part = story ? storyParts(story).find((p) => p.ref === ref) : undefined;
  if (!film || !story || !part) return null;
  const cast = castItems(film.cast, library).find((x) => x.ref === ref)?.item;
  const others = library.filter((x) => x.kind === part.kind && x.id !== cast?.id);

  const drawPart = async () => {
    const made = await addPart(id, part);
    await draw(made.id, story.look);
  };

  const bring = async (from: From) => {
    setError(null);
    setBusy(from);
    // A photo shows its own look, so Claude's words for the part are left out.
    const made = addItem(part.kind, { name: part.name });
    try {
      if (await photograph(made.id, from)) await changeCast(id, { [ref]: made.id });
      else removeItem(made.id);
    } catch (e) {
      removeItem(made.id);
      setError(e instanceof Error && e.message ? e.message : 'That photo couldn’t be opened. Try another one.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <View style={{ flex: 1 }}>
      <SheetHeader
        title={part.name}
        subtitle={cast ? (nameOf(cast) === part.name ? 'From your library' : `${nameOf(cast)}, from your library`) : 'Add a picture and every new shot keeps to it'}
        action={cast ? <IconButton icon={Replace} label="Choose another" onPress={() => void changeCast(id, { [ref]: null })} /> : undefined}
      />
      <ScrollView contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + space.xxl }]} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
        {cast ? (
          <ItemEditor item={cast} style={story.look} />
        ) : (
          <>
            {part.look ? <Text variant="body">{part.look}</Text> : null}
            <Button title={part.kind === 'person' ? 'Draw them' : 'Draw it'} detail={usd(PICTURE_USD)} icon={Paintbrush} disabled={busy !== null || !part.look} onPress={() => void drawPart()} />
            <View style={styles.photos}>
              <View style={{ flex: 1 }}>
                <Button title="Camera" icon={Camera} variant="secondary" loading={busy === 'camera'} disabled={busy !== null} onPress={() => void bring('camera')} />
              </View>
              <View style={{ flex: 1 }}>
                <Button title="Gallery" icon={Images} variant="secondary" loading={busy === 'gallery'} disabled={busy !== null} onPress={() => void bring('gallery')} />
              </View>
            </View>
            {error ? (
              <Text variant="caption" tone="danger" accessibilityRole="alert">
                {error}
              </Text>
            ) : null}
            {others.length && !busy ? (
              <Field label={FROM_LIBRARY[part.kind]} bare>
                <View style={styles.grid}>
                  {others.map((x) => (
                    <LibraryTile key={x.id} kind={x.kind} name={nameOf(x)} item={x} onPress={() => void changeCast(id, { [ref]: x.id })} />
                  ))}
                </View>
              </Field>
            ) : null}
          </>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: gutter, gap: space.xl },
  photos: { flexDirection: 'row', gap: space.md },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md },
});
