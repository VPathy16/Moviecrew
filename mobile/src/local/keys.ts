import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { create } from 'zustand';

import type { StorageKeys } from '@/lib/storage';

/**
 * The person's own provider keys, in the device keychain (iOS Keychain,
 * Android Keystore). They leave the phone only in requests to the provider
 * they belong to. The browser build keeps them in local storage.
 */

export type Keys = { openrouter: string | null; anthropic: string | null; storage: StorageKeys | null };
type KeyState = Keys & { loaded: boolean };

const NAMES = { openrouter: 'key.openrouter', anthropic: 'key.anthropic', storage: 'key.storage' } as const;
const web = Platform.OS === 'web';

const read = (name: string) => (web ? Promise.resolve(globalThis.localStorage?.getItem(name) ?? null) : SecureStore.getItemAsync(name));
const write = async (name: string, value: string | null) => {
  if (web) {
    if (value) globalThis.localStorage?.setItem(name, value);
    else globalThis.localStorage?.removeItem(name);
    return;
  }
  if (value) await SecureStore.setItemAsync(name, value, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY });
  else await SecureStore.deleteItemAsync(name);
};

export const useKeys = create<KeyState>(() => ({ openrouter: null, anthropic: null, storage: null, loaded: false }));

export async function loadKeys() {
  const [openrouter, anthropic, storage] = await Promise.all([read(NAMES.openrouter), read(NAMES.anthropic), read(NAMES.storage)]).catch(() => [null, null, null]);
  useKeys.setState({ openrouter, anthropic, storage: storage ? (JSON.parse(storage) as StorageKeys) : null, loaded: true });
}

export async function saveKeys(keys: Keys) {
  await Promise.all([
    write(NAMES.openrouter, keys.openrouter),
    write(NAMES.anthropic, keys.anthropic),
    write(NAMES.storage, keys.storage && JSON.stringify(keys.storage)),
  ]);
  useKeys.setState(keys);
}

/** The OpenRouter key, or an error fit to show when there is none. */
export function openRouterKey() {
  const key = useKeys.getState().openrouter;
  if (!key) throw new Error('Add your OpenRouter key in Settings to generate shots.');
  return key;
}
