import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { create } from 'zustand';

/**
 * The person's own provider keys, in the device keychain (iOS Keychain,
 * Android Keystore). They leave the phone only in requests to the provider
 * they belong to. The browser build keeps them in local storage.
 */

export type Keys = { openrouter: string | null; anthropic: string | null };
type KeyState = Keys & { loaded: boolean };

const NAMES = { openrouter: 'key.openrouter', anthropic: 'key.anthropic' } as const;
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

export const useKeys = create<KeyState>(() => ({ openrouter: null, anthropic: null, loaded: false }));

export async function loadKeys() {
  const [openrouter, anthropic] = await Promise.all([read(NAMES.openrouter), read(NAMES.anthropic)]).catch(() => [null, null]);
  useKeys.setState({ openrouter, anthropic, loaded: true });
}

export async function saveKeys(keys: Keys) {
  await Promise.all([write(NAMES.openrouter, keys.openrouter), write(NAMES.anthropic, keys.anthropic)]);
  useKeys.setState(keys);
}

/** The OpenRouter key, or an error fit to show when there is none. */
export function openRouterKey() {
  const key = useKeys.getState().openrouter;
  if (!key) throw new Error('Add your OpenRouter key in Settings to generate shots.');
  return key;
}
