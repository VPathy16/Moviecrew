import { signedLink, type StorageKeys } from '@/lib/storage';

import { ProviderError } from './http';

/**
 * The person's own Cloudflare R2 bucket. It holds a recording just long
 * enough for a video model to fetch it: the model gets a private link that
 * lasts an hour, and the file is deleted when the shot is done.
 */

const MODEL_LINK = 60 * 60;
const OWN_LINK = 15 * 60;

export const uploadLink = (keys: StorageKeys, object: string) => signedLink(keys, 'PUT', object, OWN_LINK);
export const modelLink = (keys: StorageKeys, object: string) => signedLink(keys, 'GET', object, MODEL_LINK);

async function call(url: string, init: RequestInit) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 20_000);
  try {
    return await fetch(url, { ...init, signal: abort.signal });
  } catch {
    throw new ProviderError('Couldn’t reach Cloudflare. Check the address and your internet.', null);
  } finally {
    clearTimeout(timer);
  }
}

export function refuse(status: number): never {
  throw new ProviderError(
    status === 401 || status === 403
      ? 'Cloudflare refused these keys. The token needs Object Read & Write on this bucket.'
      : status === 404
        ? 'Cloudflare has no bucket with this name.'
        : `Cloudflare storage answered with an error (${status}).`,
    status,
  );
}

export async function removeObject(keys: StorageKeys, object: string) {
  const reply = await call(signedLink(keys, 'DELETE', object, OWN_LINK), { method: 'DELETE' });
  if (!reply.ok && reply.status !== 404) refuse(reply.status);
}

/** Writes, reads back and deletes a tiny file: the three things a recording needs. */
export async function checkStorage(keys: StorageKeys, object: string) {
  const text = 'MovieCrew';
  const put = await call(uploadLink(keys, object), { method: 'PUT', body: text });
  if (!put.ok) refuse(put.status);
  const got = await call(modelLink(keys, object), {});
  if (!got.ok) refuse(got.status);
  if ((await got.text()) !== text) throw new ProviderError('Cloudflare returned something else than was stored. Check the address.', null);
  await removeObject(keys, object);
}
