/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { frameSize, shotPrice, videoModelsFrom, type CatalogueEntry } from './videoModels.ts';

// Trimmed from https://openrouter.ai/api/v1/videos/models on 2026-12-23.
const wan: CatalogueEntry = {
  id: 'alibaba/wan-3.0', name: 'Alibaba: Wan 3.0', supported_frame_images: ['first_frame', 'last_frame'], supported_durations: [2, 5, 10],
  supported_resolutions: ['480p', '720p', '1080p'], supported_aspect_ratios: ['16:9', '9:16'], generate_audio: true,
  pricing_skus: { duration_seconds_480p: '0.05', duration_seconds_720p: '0.1', duration_seconds_1080p: '0.2' }, required_input_modalities: ['text'],
};
const veo: CatalogueEntry = {
  id: 'google/veo-3.1', supported_frame_images: ['first_frame', 'last_frame'], supported_durations: [4, 6, 8], generate_audio: true,
  pricing_skus: { duration_seconds_with_audio: '0.40', duration_seconds_without_audio: '0.20' }, required_input_modalities: ['text'],
};
const seedance: CatalogueEntry = { id: 'bytedance/seedance-2.0', supported_durations: [-1, 4, 5], pricing_skus: { video_tokens: '0.000007' }, required_input_modalities: ['text'] };
const grok: CatalogueEntry = { id: 'x-ai/grok-imagine-video', supported_frame_images: ['first_frame'], supported_durations: [1, 5], pricing_skus: { cents_per_video_output_second_720p: '7' }, required_input_modalities: [] };
const muse: CatalogueEntry = { id: 'meta/muse-video-2', supported_frame_images: [], supported_durations: [4, 8], input_modalities: [{ type: 'text' }, { type: 'image' }], required_input_modalities: ['text'] };
const edit: CatalogueEntry = { id: 'black-forest-labs/flux-video-edit', required_input_modalities: ['text', 'video'], pricing_skus: { cents_per_second_output: '3' } };
const avatar: CatalogueEntry = { id: 'heygen/avatar-iv', supported_durations: [5], required_input_modalities: ['image', 'audio'] };

test('the app offers models that start from words or a frame', () => {
  const models = videoModelsFrom([wan, veo, seedance, grok, muse, edit, avatar]);
  assert.deepEqual(models.map((m) => m.id), ['alibaba/wan-3.0', 'google/veo-3.1', 'bytedance/seedance-2.0', 'x-ai/grok-imagine-video', 'meta/muse-video-2']);
  const [w, , s, g, m] = models;
  assert.equal(w!.name, 'Wan 3.0');
  assert.deepEqual(s!.durations, [4, 5]);
  assert.equal(g!.from_text, true);
  assert.equal(m!.picture_as_reference, true);
  assert.equal(m!.audio_always, true);
});

test('shot prices from every kind of SKU', () => {
  assert.equal(shotPrice(wan, { seconds: 5, resolution: '720p', ratio: '16:9', audio: false }), 0.5);
  assert.equal(shotPrice(veo, { seconds: 8, resolution: '1080p', ratio: '16:9', audio: true }), 3.2);
  assert.equal(shotPrice(veo, { seconds: 8, resolution: '1080p', ratio: '16:9', audio: false }), 1.6);
  assert.equal(shotPrice(grok, { seconds: 5, resolution: '720p', ratio: '16:9', audio: false })!.toFixed(2), '0.35');
  // 1280×720×24/1024 tokens a second × 5 s × $0.000007
  assert.equal(shotPrice(seedance, { seconds: 5, resolution: '720p', ratio: '16:9', audio: false })!.toFixed(4), '0.7560');
  assert.equal(shotPrice(muse, { seconds: 5, resolution: '720p', ratio: '16:9', audio: false }), null);
  assert.deepEqual(frameSize('1080p', '9:16'), { width: 1080, height: 1920 });
});
