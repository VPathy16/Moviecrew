import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

/**
 * Temporary private links to a Cloudflare R2 bucket, pure so they are tested
 * in node (storage.test.ts). The signing is the studio's
 * (S3AssetStore.signed_read_url in moviecrew/assets.py): one link allows one
 * method on one object until it expires, and never contains the secret key.
 */

export type StorageKeys = { endpoint: string; bucket: string; accessKey: string; secretKey: string };

const encode = (text: string) => encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const mac = (key: Uint8Array, text: string) => hmac(sha256, key, utf8ToBytes(text));

export function signedLink(keys: StorageKeys, method: 'GET' | 'PUT' | 'DELETE', object: string, seconds: number, now = new Date()) {
  const stamp = now.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const date = stamp.slice(0, 8);
  const scope = `${date}/auto/s3/aws4_request`;
  const [scheme, host] = keys.endpoint.split('://') as [string, string];
  const path = `/${[keys.bucket, ...object.split('/')].map(encode).join('/')}`;
  const query = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${keys.accessKey}/${scope}`],
    ['X-Amz-Date', stamp],
    ['X-Amz-Expires', String(seconds)],
    ['X-Amz-SignedHeaders', 'host'],
  ]
    .map(([k, v]) => `${k}=${encode(v!)}`)
    .join('&');
  const request = [method, path, query, `host:${host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', stamp, scope, bytesToHex(sha256(utf8ToBytes(request)))].join('\n');
  const key = [date, 'auto', 's3', 'aws4_request'].reduce(mac, utf8ToBytes(`AWS4${keys.secretKey}`));
  return `${scheme}://${host}${path}?${query}&X-Amz-Signature=${bytesToHex(mac(key, toSign))}`;
}

export type StorageForm = { endpoint: string; bucket: string; accessKey: string; secretKey: string };

/**
 * What was typed, tidied. Takes Cloudflare's S3 address with or without the
 * bucket on the end, or just the account ID. Null when all four are empty.
 */
export function readStorageForm(form: StorageForm): StorageKeys | null {
  const [address, bucket, accessKey, secretKey] = [form.endpoint, form.bucket, form.accessKey, form.secretKey].map((v) => v.trim()) as [string, string, string, string];
  if (!address && !bucket && !accessKey && !secretKey) return null;
  const typed = /^[0-9a-f]{32}$/i.test(address) ? `${address}.r2.cloudflarestorage.com` : address.replace(/^https:\/\//i, '');
  const [host = '', path = ''] = typed.split('/');
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(host)) throw new Error('Enter the S3 address from Cloudflare, or your account ID.');
  if (!(bucket || path)) throw new Error('Enter the bucket’s name.');
  if (!accessKey || !secretKey) throw new Error('Enter both the access key ID and the secret access key.');
  return { endpoint: `https://${host.toLowerCase()}`, bucket: bucket || path, accessKey, secretKey };
}
