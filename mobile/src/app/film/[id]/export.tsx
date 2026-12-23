import { useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import { AlertCircle, Film, Share } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Switch, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ApiError } from '@/api/client';
import type { FilmItem, SequenceState } from '@/api/schema';
import { timelineKeys, useFilmItems, useStartExport, type ExportBody } from '@/api/timeline';
import { Button } from '@/components/Button';
import { ChoiceRow } from '@/components/ChoiceRow';
import { IconButton } from '@/components/IconButton';
import { SheetHeader } from '@/components/SheetHeader';
import { Text } from '@/components/Text';
import { color, gutter, radius, space } from '@/design/tokens';
import { shareFilm } from '@/lib/share';
import { clipStarts, timecode, toSeconds } from '@/lib/timeline';

type Quality = ExportBody['quality'];

const QUALITY: readonly { value: Quality; label: string; note: string }[] = [
  { value: 'standard', label: 'Standard', note: 'Small file, quick to send.' },
  { value: 'high', label: 'High', note: 'Sharper detail, about twice the size.' },
  { value: 'best', label: 'Best', note: 'Near lossless, for editing or festivals.' },
];

const WORKING = new Set(['queued', 'submitting', 'running']);

/**
 * Render the timeline into one film on the server, then share it. Size and
 * shape are the timeline's canvas, so the film matches what the preview
 * showed; quality and subtitles are chosen here. Past exports stay listed.
 */
export default function Export() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const client = useQueryClient();
  const items = useFilmItems(id);
  const start = useStartExport(id);

  const [quality, setQuality] = useState<Quality>('high');
  const [subtitles, setSubtitles] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const state = client.getQueryData<SequenceState>(timelineKeys.sequence(id));
  const canvas = state?.sequence.canvas;
  const length = state ? timecode(toSeconds(clipStarts(state.sequence.primary).total, state.sequence.rate)) : null;

  const exports = useMemo(
    () => (items.data ?? []).filter((i) => i.kind === 'export').sort((a, b) => (b.created ?? 0) - (a.created ?? 0)),
    [items.data],
  );
  const busy = exports.some((e) => WORKING.has(e.status));

  const begin = () => {
    setError(null);
    start.mutate({ quality, subtitles }, { onError: (e) => setError(e instanceof ApiError ? e.message : 'Couldn’t start the export.') });
  };

  return (
    <View style={styles.root}>
      <SheetHeader
        title="Export"
        subtitle={[canvas ? `${canvas.aspect_ratio} · ${canvas.resolution}` : null, length].filter(Boolean).join(' · ') || undefined}
      />
      <ScrollView contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + space.xl }]}>
        <View style={styles.group}>
          <Text variant="label" tone="tertiary" caps>
            Quality
          </Text>
          <ChoiceRow label="Quality" options={QUALITY} value={quality} onChange={setQuality} />
          <Text variant="caption" tone="secondary">
            {QUALITY.find((q) => q.value === quality)?.note}
          </Text>
        </View>

        <View style={styles.toggle}>
          <View style={{ flex: 1, gap: space.xxs }}>
            <Text variant="bodyStrong">Subtitles</Text>
            <Text variant="caption" tone="secondary">
              Burn the spoken lines into the picture
            </Text>
          </View>
          <Switch
            value={subtitles}
            onValueChange={setSubtitles}
            accessibilityLabel="Subtitles"
            trackColor={{ true: color.accent, false: color.surfacePressed }}
          />
        </View>

        {error ? (
          <Text variant="caption" tone="danger" accessibilityRole="alert">
            {error}
          </Text>
        ) : null}

        <Button title={busy ? 'Exporting…' : 'Export film'} icon={Film} loading={start.isPending} disabled={busy} onPress={begin} />

        {exports.length ? (
          <View style={styles.group}>
            <Text variant="label" tone="tertiary" caps>
              Your exports
            </Text>
            {exports.map((item) => (
              <ExportRow key={item.id} film={id} item={item} />
            ))}
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

function ExportRow({ film, item }: { film: string; item: FilmItem }) {
  const [sharing, setSharing] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const settings = (item.settings ?? {}) as { quality?: string; subtitles?: boolean };
  const when = item.created ? new Date(item.created * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';
  const detail = [settings.quality ? capitalise(settings.quality) : null, settings.subtitles ? 'Subtitles' : null, item.duration_s ? timecode(item.duration_s) : null]
    .filter(Boolean)
    .join(' · ');

  const share = async () => {
    if (!item.video_url) return;
    setFailed(false);
    setSharing(0);
    try {
      await shareFilm(item.video_url, `moviecrew-${item.id.slice(0, 8)}`, setSharing);
    } catch {
      setFailed(true);
    } finally {
      setSharing(null);
    }
  };

  const working = WORKING.has(item.status);
  return (
    <View style={styles.row}>
      <View style={styles.rowIcon}>
        {working ? (
          <ActivityIndicator size="small" color={color.accent} />
        ) : item.status === 'complete' ? (
          <Film size={18} color={color.text} />
        ) : (
          <AlertCircle size={18} color={color.danger} />
        )}
      </View>
      <View style={{ flex: 1, gap: space.xxs }}>
        <Text variant="bodyStrong" numberOfLines={1}>
          {working ? 'Rendering your film' : item.status === 'complete' ? when : 'Export failed'}
        </Text>
        <Text variant="caption" tone={failed || item.status === 'failed' ? 'danger' : 'secondary'} numberOfLines={2}>
          {failed
            ? 'Couldn’t download the film. Try again.'
            : item.status === 'failed'
              ? item.error || 'Something went wrong while rendering.'
              : sharing !== null && sharing > 0
                ? `Downloading ${Math.round(sharing * 100)}%`
                : detail}
        </Text>
      </View>
      {item.status === 'complete' ? (
        sharing !== null ? (
          <ActivityIndicator color={color.accent} style={styles.spinner} />
        ) : (
          <IconButton icon={Share} label="Share film" onPress={share} />
        )
      ) : null}
    </View>
  );
}

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg },
  body: { paddingHorizontal: gutter, gap: space.xxl },
  group: { gap: space.md },
  toggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    padding: space.lg,
    borderRadius: radius.lg,
    backgroundColor: color.surface,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingVertical: space.md,
    paddingLeft: space.lg,
    paddingRight: space.sm,
    borderRadius: radius.lg,
    backgroundColor: color.surface,
  },
  rowIcon: { width: 36, height: 36, borderRadius: radius.md, backgroundColor: color.surfaceRaised, alignItems: 'center', justifyContent: 'center' },
  spinner: { width: 40 },
});
