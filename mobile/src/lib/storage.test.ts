/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readStorageForm, signedLink } from './storage.ts';

const keys = { endpoint: 'https://abc.r2.cloudflarestorage.com', bucket: 'media', accessKey: 'AKID', secretKey: 'SECRET' };
const at = new Date('2026-12-24T10:00:00Z');

test('signs a link exactly as the studio does', () => {
  // From S3AssetStore.signed_read_url in moviecrew/assets.py.
  assert.equal(
    signedLink(keys, 'GET', 'phone/a b.mp4', 3600, at),
    'https://abc.r2.cloudflarestorage.com/media/phone/a%20b.mp4?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKID%2F20261224%2Fauto%2Fs3%2Faws4_request' +
      '&X-Amz-Date=20261224T100000Z&X-Amz-Expires=3600&X-Amz-SignedHeaders=host&X-Amz-Signature=60aea48b40e56c9165e78f081aa25ac7fe14aa5f4589ad8b0d60759ca2eefe93',
  );
});

test('a link allows only its own method and never shows the secret', () => {
  const get = signedLink(keys, 'GET', 'phone/x.mp4', 60, at);
  assert.notEqual(get, signedLink(keys, 'PUT', 'phone/x.mp4', 60, at));
  assert.ok(!get.includes('SECRET'));
});

test('reads the address the ways Cloudflare shows it', () => {
  const id = '0123456789abcdef0123456789abcdef';
  const rest = { accessKey: ' AKID ', secretKey: 'SECRET' };
  const wanted = { endpoint: `https://${id}.r2.cloudflarestorage.com`, bucket: 'media', accessKey: 'AKID', secretKey: 'SECRET' };
  assert.deepEqual(readStorageForm({ endpoint: id, bucket: 'media', ...rest }), wanted);
  assert.deepEqual(readStorageForm({ endpoint: `https://${id}.r2.cloudflarestorage.com/media`, bucket: '', ...rest }), wanted);
  assert.deepEqual(readStorageForm({ endpoint: `${id}.r2.cloudflarestorage.com/`, bucket: 'media', ...rest }), wanted);
});

test('storage is optional, but not by halves', () => {
  const none = { endpoint: '', bucket: ' ', accessKey: '', secretKey: '' };
  assert.equal(readStorageForm(none), null);
  assert.throws(() => readStorageForm({ ...none, bucket: 'media' }), /address/);
  assert.throws(() => readStorageForm({ ...keys, bucket: '' }), /bucket/);
  assert.throws(() => readStorageForm({ ...keys, secretKey: '' }), /secret/);
});
