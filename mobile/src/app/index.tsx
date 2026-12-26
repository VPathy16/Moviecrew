import { router } from 'expo-router';
import { Images, Play, Plus, Scissors, Settings2, UsersRound } from 'lucide-react-native';
import { Alert, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useFilms } from '@/api/queries';
import { useStory } from '@/api/timeline';
import { Button } from '@/components/Button';
import { FilmCard } from '@/components/FilmCard';
import { IconButton } from '@/components/IconButton';
import { Poster, type Art } from '@/components/Poster';
import { Text } from '@/components/Text';
import { blocks, color, gutter, space } from '@/design/tokens';
import { deleteFilm, type Film } from '@/local/films';
import { pictureUri, posterUri } from '@/local/media';
import { useTile } from '@/local/useTile';
import { blockAt, GENRES, SAMPLE } from '@/lib/looks';
import { plannedShots } from '@/lib/story';

const HERO = blocks[3];

/** The leads cut out, else the film's first still, else its first clip, else the art for its kind of story. */
function useArt(film: Film): Art | null {
  const frame = useTile(film.cover);
  const still = plannedShots(useStory(film.id).data).find((p) => p.shot.still)?.shot.still;
  if (film.poster) return { source: { uri: posterUri(film.poster) }, cut: true };
  const uri = still ? pictureUri(still) : frame;
  if (uri) return { source: { uri }, cut: false };
  const genre = film.logline ? GENRES[film.genre] : undefined;
  return genre ? { source: genre, cut: false } : null;
}

const titleOf = (film: Film) => film.title.trim() || 'Untitled film';

/** A film being cut, or one with no story, opens on its timeline; one that is still pictures opens on its board. */
const open = (film: Film) => router.push({ pathname: film.cover || !film.logline ? '/film/[id]/timeline' : '/film/[id]/story', params: { id: film.id } });

const askDelete = (film: Film) =>
  Alert.alert(`Delete ${titleOf(film)}?`, 'Its pictures, shots and timeline are removed from this phone for good. People and places stay in your library.', [
    { text: 'Keep it', style: 'cancel' },
    { text: 'Delete', style: 'destructive', onPress: () => void deleteFilm(film.id) },
  ]);

export default function Home() {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const query = useFilms();
  const [latest, ...others] = query.data ?? [];
  const top = Math.round(insets.top) + space.sm + 46 + space.sm;
  const poster = { width, height: Math.round(Math.min(width * 1.32, (height - top) * 0.62)) };
  // An odd last card takes the whole row.
  const half = (width - gutter * 2 - space.md) / 2;

  return (
    <View style={styles.root}>
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 62 + space.xxxl + space.lg }} showsVerticalScrollIndicator={false}>
        <View>
          <View style={{ height: top, marginBottom: -1, backgroundColor: HERO.fill }} />
          <View style={[styles.header, { top: insets.top + space.sm }]}>
            <Text variant="cardTitle" tone="onAccent">
              MovieCrew
            </Text>
            <View style={styles.actions}>
              <IconButton icon={UsersRound} label="Your people, places and objects" variant="ink" tint={color.marigold} onPress={() => router.push('/library')} />
              <IconButton icon={Settings2} label="Settings" variant="ink" tint={color.marigold} onPress={() => router.push('/settings')} />
            </View>
          </View>
          {latest ? <Latest film={latest} {...poster} /> : query.isPending ? <View style={poster} /> : <Poster title={SAMPLE.title} art={{ source: SAMPLE.poster, cut: true }} block={HERO} {...poster} />}
        </View>

        <View style={styles.body}>
          {latest ? (
            <View style={styles.row}>
              {latest.cover ? (
                <>
                  <View style={styles.half}>
                    <Button title="Play" icon={Play} variant="cream" onPress={() => router.push({ pathname: '/play', params: { id: latest.id } })} />
                  </View>
                  <View style={styles.half}>
                    <Button title="Edit" icon={Scissors} variant="red" onPress={() => open(latest)} />
                  </View>
                </>
              ) : (
                <View style={styles.half}>
                  <Button title={latest.logline ? 'Open the pictures' : 'Open the timeline'} icon={latest.logline ? Images : Scissors} variant="red" onPress={() => open(latest)} />
                </View>
              )}
            </View>
          ) : query.isPending ? null : (
            <>
              <Button title="Watch this film" icon={Play} variant="cream" onPress={() => router.push('/play')} />
              <Text variant="body" tone="secondary" style={styles.pitch}>
                Made shot by shot from one idea. Tell MovieCrew yours, see it as pictures, then turn the ones you like into film.
              </Text>
            </>
          )}
          {others.length ? (
            <View style={styles.grid}>
              {others.map((film, i) => (
                <Earlier key={film.id} film={film} index={i} width={i === others.length - 1 && i % 2 === 0 ? width - gutter * 2 : half} />
              ))}
            </View>
          ) : null}
        </View>
      </ScrollView>
      <View style={[styles.footer, { paddingBottom: insets.bottom + space.lg }]}>
        <Button title="New film" icon={Plus} onPress={() => router.push('/start')} />
      </View>
    </View>
  );
}

function Latest({ film, width, height }: { film: Film; width: number; height: number }) {
  return <Poster title={titleOf(film)} art={useArt(film)} block={HERO} width={width} height={height} />;
}

function Earlier({ film, index, width }: { film: Film; index: number; width: number }) {
  return <FilmCard title={titleOf(film)} art={useArt(film)} block={blockAt(index)} width={width} onPress={() => open(film)} onLongPress={() => askDelete(film)} />;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg },
  header: { position: 'absolute', left: gutter, right: gutter, zIndex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  actions: { flexDirection: 'row', gap: space.sm },
  body: { paddingHorizontal: gutter, paddingTop: space.xl, gap: space.md },
  row: { flexDirection: 'row', gap: space.md },
  half: { flex: 1 },
  pitch: { textAlign: 'center', paddingHorizontal: space.lg, paddingTop: space.xs },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md },
  footer: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: gutter, paddingTop: space.md, backgroundColor: color.bar },
});
