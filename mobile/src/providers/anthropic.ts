import { fetchJson } from './http';

/** Anthropic, called from the phone with the person's key. The crew's planning arrives in a later build. */

export const API = 'https://api.anthropic.com/v1';

export async function checkKey(key: string) {
  await fetchJson(`${API}/models?limit=1`, {
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
    timeoutMs: 15_000,
  });
}
