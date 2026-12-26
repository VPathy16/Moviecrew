import * as Crypto from 'expo-crypto';
import { router } from 'expo-router';
import { ChevronDown, ChevronUp, Cloud, Eye, EyeOff, PenLine, X, type LucideIcon } from 'lucide-react-native';
import { useState, type ReactNode } from 'react';
import { KeyboardAvoidingView, Linking, Platform, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/Button';
import { Field } from '@/components/Field';
import { IconButton } from '@/components/IconButton';
import { ScalePressable } from '@/components/Pressable';
import { Text } from '@/components/Text';
import { color, font, gutter, radius, space } from '@/design/tokens';
import { saveKeys, useKeys } from '@/local/keys';
import { usd } from '@/lib/pricing';
import { readStorageForm, type StorageForm } from '@/lib/storage';
import { checkKey as checkAnthropic } from '@/providers/anthropic';
import { checkKey as checkOpenRouter } from '@/providers/openrouter';
import { checkStorage } from '@/providers/storage';

type Problem = { field: 'openrouter' | 'anthropic' | 'storage'; message: string };

/**
 * The person's own provider keys. Opened from the home screen, and by the
 * first thing that costs money. Only the OpenRouter key is needed. Each key is checked with its provider before it is saved, and
 * kept only in this phone's keychain.
 */
export default function Settings() {
  const insets = useSafeAreaInsets();
  const saved = useKeys();
  const [openrouter, setOpenrouter] = useState(saved.openrouter ?? '');
  const [anthropic, setAnthropic] = useState(saved.anthropic ?? '');
  const [storage, setStorage] = useState<StorageForm>(saved.storage ?? { endpoint: '', bucket: '', accessKey: '', secretKey: '' });
  const [storageOpen, setStorageOpen] = useState(saved.storage !== null);
  const [anthropicOpen, setAnthropicOpen] = useState(saved.anthropic !== null);
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [credit, setCredit] = useState<number | null>(null);
  const firstRun = !saved.openrouter;

  const save = async () => {
    setProblem(null);
    setChecking(true);
    const or = openrouter.trim();
    const an = anthropic.trim() || null;
    try {
      const { remaining } = await checkOpenRouter(or).catch((e: Error) => {
        throw { field: 'openrouter', message: e.message } satisfies Problem;
      });
      if (an) {
        await checkAnthropic(an).catch((e: Error) => {
          throw { field: 'anthropic', message: e.message } satisfies Problem;
        });
      }
      const bucket = await (async () => {
        const keys = readStorageForm(storage);
        if (keys) await checkStorage(keys, `phone/check-${Crypto.randomUUID()}.txt`);
        return keys;
      })().catch((e: Error) => {
        throw { field: 'storage', message: e.message } satisfies Problem;
      });
      setCredit(remaining);
      await saveKeys({ openrouter: or, anthropic: an, storage: bucket });
      if (router.canGoBack()) router.back();
      else router.replace('/');
    } catch (e) {
      setProblem(e as Problem);
    } finally {
      setChecking(false);
    }
  };

  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        contentContainerStyle={[styles.body, { paddingTop: insets.top + space.lg, paddingBottom: insets.bottom + space.xl }]}
        keyboardShouldPersistTaps="handled"
      >
        {router.canGoBack() ? <IconButton icon={X} label="Close" onPress={() => router.back()} /> : null}

        <View style={{ gap: space.sm }}>
          <Text variant="hero" accessibilityRole="header">
            {firstRun ? 'One key to start' : 'Your keys'}
          </Text>
          <Text variant="body" tone="secondary">
            MovieCrew writes, draws and films with your own OpenRouter account. You pay OpenRouter for what you make, and you see each price
            before you tap. The key stays on this phone.
          </Text>
        </View>

        <KeyField
          label="OpenRouter key"
          value={openrouter}
          onChange={setOpenrouter}
          placeholder="sk-or-v1-…"
          error={problem?.field === 'openrouter' ? problem.message : null}
          help="openrouter.ai/keys"
          url="https://openrouter.ai/keys"
        />

        <View style={{ gap: space.md }}>
          <Fold icon={PenLine} title="Anthropic key" says={saved.anthropic ? 'In use for writing.' : 'Not needed. Add one to pay for writing there instead.'} open={anthropicOpen} onToggle={() => setAnthropicOpen(!anthropicOpen)}>
            <KeyField
              label="Anthropic key"
              value={anthropic}
              onChange={setAnthropic}
              placeholder="sk-ant-…"
              error={problem?.field === 'anthropic' ? problem.message : null}
              help="console.anthropic.com"
              url="https://console.anthropic.com/settings/keys"
            />
          </Fold>
          <Fold icon={Cloud} title="Cloudflare storage" says={saved.storage ? `Using ${saved.storage.bucket}.` : 'Not needed. Lets Wan and HappyWan use videos you filmed.'} open={storageOpen} onToggle={() => setStorageOpen(!storageOpen)}>
            <Text variant="caption" tone="secondary">
              Your own R2 bucket. MovieCrew on a computer can share it: its Settings show the address and bucket, but hide the keys, so make a new
              token for this phone. A video stays there only until its shot is done.
            </Text>
            <PlainField label="S3 address" value={storage.endpoint} onChange={(endpoint) => setStorage({ ...storage, endpoint })} placeholder="https://….r2.cloudflarestorage.com" />
            <PlainField label="Bucket" value={storage.bucket} onChange={(bucket) => setStorage({ ...storage, bucket })} placeholder="moviecrew" />
            <PlainField label="Access key ID" value={storage.accessKey} onChange={(accessKey) => setStorage({ ...storage, accessKey })} placeholder="32 letters and numbers" />
            <KeyField
              label="Secret access key"
              value={storage.secretKey}
              onChange={(secretKey) => setStorage({ ...storage, secretKey })}
              placeholder="64 letters and numbers"
              error={problem?.field === 'storage' ? problem.message : null}
              help="dash.cloudflare.com"
              url="https://dash.cloudflare.com/?to=/:account/r2/api-tokens"
            />
          </Fold>
        </View>

        {credit !== null ? (
          <Text variant="caption" tone="secondary">
            {usd(credit)} of OpenRouter credit left.
          </Text>
        ) : null}

        <Button title={firstRun ? 'Save and start' : 'Save'} loading={checking} disabled={!openrouter.trim()} onPress={() => void save()} />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/** Something most people never need, closed until they ask. */
function Fold({ icon: Icon, title, says, open, onToggle, children }: { icon: LucideIcon; title: string; says: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <View style={{ gap: space.lg }}>
      <ScalePressable accessibilityRole="button" accessibilityLabel={`${title}. ${says}`} accessibilityState={{ expanded: open }} onPress={onToggle} style={styles.fold}>
        <Icon size={22} color={color.accent} strokeWidth={2.2} />
        <View style={{ flex: 1, gap: space.xxs }}>
          <Text variant="headline">{title}</Text>
          <Text variant="caption" tone="secondary">
            {says}
          </Text>
        </View>
        {open ? <ChevronUp size={20} color={color.text} /> : <ChevronDown size={20} color={color.text} />}
      </ScalePressable>
      {open ? children : null}
    </View>
  );
}

function PlainField(p: { label: string; value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <Field label={p.label}>
      <TextInput
        value={p.value}
        onChangeText={p.onChange}
        placeholder={p.placeholder}
        placeholderTextColor={color.textTertiary}
        selectionColor={color.accent}
        autoCapitalize="none"
        autoCorrect={false}
        accessibilityLabel={p.label}
        style={[styles.input, { marginVertical: -space.xs }]}
      />
    </Field>
  );
}

function KeyField(p: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  error: string | null;
  help: string;
  url: string;
}) {
  const [reveal, setReveal] = useState(false);
  return (
    <View style={{ gap: space.sm }}>
      <Field label={p.label}>
        <View style={styles.row}>
          <TextInput
            value={p.value}
            onChangeText={p.onChange}
            placeholder={p.placeholder}
            placeholderTextColor={color.textTertiary}
            selectionColor={color.accent}
            secureTextEntry={!reveal}
            autoCapitalize="none"
            autoCorrect={false}
            textContentType="password"
            accessibilityLabel={p.label}
            style={[styles.input, { flex: 1 }]}
          />
          <IconButton icon={reveal ? EyeOff : Eye} variant="plain" label={reveal ? `Hide ${p.label}` : `Show ${p.label}`} onPress={() => setReveal((r) => !r)} />
        </View>
      </Field>
      {p.error ? (
        <View style={styles.problem} accessibilityRole="alert">
          <Text variant="caption" tone="secondary">
            {p.error}
          </Text>
        </View>
      ) : (
        <ScalePressable accessibilityRole="link" onPress={() => void Linking.openURL(p.url)} style={styles.help}>
          <Text variant="caption" tone="tertiary">
            Get one at <Text variant="caption" tone="accent">{p.help}</Text>
          </Text>
        </ScalePressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg },
  body: { paddingHorizontal: gutter, gap: space.xxl },
  fold: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    padding: space.lg,
    borderRadius: radius.lg,
    backgroundColor: color.surface,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginVertical: -space.sm },
  input: { color: color.text, fontFamily: font.regular, fontSize: 17, lineHeight: 22, padding: 0, minHeight: 28 },
  problem: { padding: space.md, borderRadius: radius.md, backgroundColor: color.dangerSoft },
  help: { alignSelf: 'flex-start', paddingVertical: space.xxs },
});
