import { useLocalSearchParams } from 'expo-router';
import { Clapperboard, Download, Share2, Trash2, X } from 'lucide-react-native';
import { useState } from 'react';
import { Alert, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useExports, useFilm, useSequence } from '@/api/timeline';
import { Button } from '@/components/Button';
import { ChoiceRow } from '@/components/ChoiceRow';
import { Field } from '@/components/Field';
import { IconButton } from '@/components/IconButton';
import { SheetHeader } from '@/components/SheetHeader';
import { Text } from '@/components/Text';
import { color, gutter, radius, space } from '@/design/tokens';
import { exportPlan, fileSize, type Quality } from '@/lib/exportPlan';
import { RESOLUTIONS } from '@/lib/sequence';
import { timecode } from '@/lib/timeline';
import { cancelExport, deleteExport, saveExport, shareExport, startExport, useExportState, type FilmExport } from '@/local/exports';

const QUALITY: readonly { value: Quality; label: string }[] = [
  { value: 'standard', label: 'Standard' },
  { value: 'high', label: 'High' },
  { value: 'best', label: 'Best' },
];

const SIZES = RESOLUTIONS.map((r) => ({ value: r as string, label: r }));

/** Renders the timeline into one film on the phone, then saves or shares it. */
export default function Export() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const film = useFilm(id);
  const state = useSequence(id).data;
  // The film just made comes first, ready to save or share.
  const [latest, ...earlier] = useExports(id).data ?? [];
  const { running, failed } = useExportState();

  const [sizeChoice, setSize] = useState<string | null>(null);
  const [quality, setQuality] = useState<Quality>('high');

  const canvas = state?.sequence.canvas;
  const resolution = sizeChoice ?? canvas?.resolution ?? '720p';
  const plan = state ? exportPlan(state.sequence, state.media ?? {}, { resolution, quality }) : null;
  const mine = running?.film === id ? running : null;

  return (
    <View style={styles.root}>
      <SheetHeader title="Save or share" subtitle={plan && canvas ? `${canvas.aspect_ratio} · ${timecode(plan.seconds)}` : undefined} />
      <ScrollView contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + space.xxl }]}>
        {latest && !mine ? (
          <Field label="Latest export">
            <ExportRow key={latest.id} film={id} item={latest} />
          </Field>
        ) : null}

        {mine ? (
          <Progress fraction={mine.fraction} />
        ) : (
          <>
            <Field label="Resolution" bare>
              <ChoiceRow label="Resolution" options={SIZES} value={resolution} onChange={setSize} />
            </Field>
            <Field label="Quality" bare>
              <ChoiceRow label="Quality" options={QUALITY} value={quality} onChange={setQuality} />
            </Field>
            <Button
              title="Save the film"
              detail={plan ? `about ${fileSize(plan.bytes)}` : undefined}
              icon={Clapperboard}
              disabled={!plan?.clips.length || running !== null}
              onPress={() => state && void startExport(id, film.data?.title ?? '', state, { resolution, quality })}
            />
            {running ? (
              <Text variant="caption" tone="secondary">
                Another film is exporting. This one can start when it’s done.
              </Text>
            ) : null}
          </>
        )}

        {failed?.film === id ? (
          <Text variant="caption" tone="danger" accessibilityRole="alert">
            {failed.message}
          </Text>
        ) : null}

        {earlier.length ? (
          <Field label="Earlier exports">
            <View style={styles.list}>
              {earlier.map((item) => (
                <ExportRow key={item.id} film={id} item={item} />
              ))}
            </View>
          </Field>
        ) : null}
      </ScrollView>
    </View>
  );
}

function Progress({ fraction }: { fraction: number }) {
  const percent = Math.round(fraction * 100);
  return (
    <View style={styles.progress}>
      <View style={styles.progressHead}>
        <View style={{ flex: 1, gap: space.xxs }}>
          <Text variant="headline">Making your film</Text>
          <Text variant="caption" tone="secondary">
            Keep MovieCrew open until it’s done.
          </Text>
        </View>
        <Text variant="numeric">{percent}%</Text>
        <IconButton icon={X} label="Cancel export" onPress={() => void cancelExport()} />
      </View>
      <View style={styles.track} accessibilityRole="progressbar" accessibilityLabel="Export progress" accessibilityValue={{ min: 0, max: 100, now: percent }}>
        <View style={[styles.fill, { width: `${percent}%` }]} />
      </View>
    </View>
  );
}

function ExportRow({ film, item }: { film: string; item: FilmExport }) {
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);

  const save = async () => {
    setSaving(true);
    try {
      await saveExport(item);
      setNote({ text: 'Saved to your gallery', bad: false });
    } catch (e) {
      setNote({ text: e instanceof Error && e.message ? e.message : 'Couldn’t save it.', bad: true });
    } finally {
      setSaving(false);
    }
  };

  const share = () => shareExport(item).catch(() => setNote({ text: 'Couldn’t open sharing.', bad: true }));

  const remove = () =>
    Alert.alert('Delete this export?', 'Copies you saved or shared stay where they are.', [
      { text: 'Keep', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void deleteExport(film, item) },
    ]);

  return (
    <View style={styles.row}>
      <View style={{ flex: 1, gap: space.xxs }}>
        <Text variant="bodyStrong" numberOfLines={1}>
          {new Date(item.created).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}
        </Text>
        <Text variant="caption" tone={note?.bad ? 'danger' : 'secondary'} numberOfLines={2} accessibilityLiveRegion="polite">
          {note?.text ?? `${item.resolution} · ${timecode(item.seconds)} · ${fileSize(item.bytes)}`}
        </Text>
      </View>
      <IconButton icon={Download} label="Save to gallery" disabled={saving} onPress={() => void save()} />
      <IconButton icon={Share2} label="Share film" onPress={() => void share()} />
      <IconButton icon={Trash2} label="Delete export" variant="plain" onPress={remove} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg },
  body: { paddingHorizontal: gutter, gap: space.xxl },
  list: { gap: space.lg },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  progress: { gap: space.lg, padding: space.lg, borderRadius: radius.lg, backgroundColor: color.surface },
  progressHead: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  track: { height: 6, borderRadius: radius.pill, backgroundColor: color.surfacePressed, overflow: 'hidden' },
  fill: { height: 6, borderRadius: radius.pill, backgroundColor: color.accent },
});
