import * as Crypto from 'expo-crypto';
import { router } from 'expo-router';
import { ChevronDown, ChevronUp, Cloud, Eye, EyeOff, KeyRound, X } from 'lucide-react-native';
import { useState } from 'react';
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
 * The person's own provider keys. Shown on first launch and from the home
 * screen. Each key is checked with its provider before it is saved, and
 * kept only in this phone's keychain.
 */
export default function Settings() {
  const insets = useSafeAreaInsets();
  const saved = useKeys();
  const [openrouter, setOpenrouter] = useState(saved.openrouter ?? '');
  const [anthropic, setAnthropic] = useState(saved.anthropic ?? '');
  const [storage, setStorage] = useState<StorageForm>(saved.storage ?? { endpoint: '', bucket: '', accessKey: '', secretKey: '' });
  const [storageOpen, setStorageOpen] = useState(saved.storage !== null);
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
        <View style={styles.top}>
          <View style={styles.badge}>
            <KeyRound size={22} color={color.accent} strokeWidth={2} />
          </View>
          {!firstRun && router.canGoBack() ? <IconButton icon={X} label="Close" onPress={() => router.back()} /> : null}
        </View>

        <View style={{ gap: space.sm }}>
          <Text variant="hero" accessibilityRole="header">
            {firstRun ? 'Bring your keys' : 'Your keys'}
          </Text>
          <Text variant="body" tone="secondary">
            MovieCrew makes shots with your own OpenRouter account and plans films with Anthropic. You pay them directly for what you
            generate. Keys stay on this phone.
          </Text>
        </View>

        <KeyField
          label="OpenRouter key"
          aside="Required"
          value={openrouter}
          onChange={setOpenrouter}
          placeholder="sk-or-v1-…"
          error={problem?.field === 'openrouter' ? problem.message : null}
          help="openrouter.ai/keys"
          url="https://openrouter.ai/keys"
        />
        <KeyField
          label="Anthropic key"
          aside="For the crew"
          value={anthropic}
          onChange={setAnthropic}
          placeholder="sk-ant-…"
          error={problem?.field === 'anthropic' ? problem.message : null}
          help="console.anthropic.com"
          url="https://console.anthropic.com/settings/keys"
        />

        <View style={{ gap: space.lg }}>
          <ScalePressable
            accessibilityRole="button"
            accessibilityLabel="Cloudflare storage, optional"
            accessibilityState={{ expanded: storageOpen }}
            onPress={() => setStorageOpen((o) => !o)}
            style={styles.storage}
          >
            <Cloud size={22} color={color.accent} strokeWidth={2} />
            <View style={{ flex: 1, gap: space.xxs }}>
              <Text variant="headline">Cloudflare storage</Text>
              <Text variant="caption" tone="secondary">
                {saved.storage ? `Using ${saved.storage.bucket}.` : 'Optional.'} Lets Wan and HappyWan use videos you filmed.
              </Text>
            </View>
            {storageOpen ? <ChevronUp size={20} color={color.textTertiary} /> : <ChevronDown size={20} color={color.textTertiary} />}
          </ScalePressable>
          {storageOpen ? (
            <>
              <Text variant="caption" tone="secondary">
                Your own R2 bucket. MovieCrew on a computer can share it: its Settings show the address and bucket, but hide the keys, so make a
                new token for this phone. A video stays there only until its shot is done.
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
            </>
          ) : null}
        </View>

        {credit !== null ? (
          <Text variant="caption" tone="secondary">
            {usd(credit)} of OpenRouter credit left.
          </Text>
        ) : null}

        <Button title={firstRun ? 'Start making films' : 'Save keys'} loading={checking} disabled={!openrouter.trim()} onPress={() => void save()} />
      </ScrollView>
    </KeyboardAvoidingView>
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
  aside?: string;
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
      <Field label={p.label} aside={p.aside}>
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
  top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  badge: { width: 48, height: 48, borderRadius: radius.md, backgroundColor: color.accentSoft, alignItems: 'center', justifyContent: 'center' },
  storage: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    padding: space.lg,
    borderRadius: radius.lg,
    backgroundColor: color.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairline,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginVertical: -space.sm },
  input: { color: color.text, fontFamily: font.regular, fontSize: 17, lineHeight: 22, padding: 0, minHeight: 28 },
  problem: { padding: space.md, borderRadius: radius.md, backgroundColor: 'rgba(255,90,95,0.10)' },
  help: { alignSelf: 'flex-start', paddingVertical: space.xxs },
});
