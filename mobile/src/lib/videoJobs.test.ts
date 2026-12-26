/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { jobState, videoBody } from './videoJobs.ts';

test('frames are pinned; a reference only goes when nothing is pinned', () => {
  const base = { model: 'm', prompt: 'p', duration: 5, aspect_ratio: '16:9', resolution: '720p', generate_audio: false };
  assert.deepEqual(videoBody({ ...base, first_frame: 'data:a', last_frame: 'data:b', references: ['data:c'] }).frame_images, [
    { type: 'image_url', image_url: { url: 'data:a' }, frame_type: 'first_frame' },
    { type: 'image_url', image_url: { url: 'data:b' }, frame_type: 'last_frame' },
  ]);
  const ref = videoBody({ ...base, references: ['data:c'] });
  assert.equal('frame_images' in ref, false);
  assert.deepEqual(ref.input_references, [{ type: 'image_url', image_url: { url: 'data:c' } }]);
  assert.equal('input_references' in videoBody(base), false);
});

test('a movement travels beside the performer, never with pinned frames', () => {
  const base = { model: 'm', prompt: 'p', duration: 5, aspect_ratio: '16:9', resolution: '720p', generate_audio: true, references: ['data:c'], motion: 'https://v' };
  assert.deepEqual(videoBody({ ...base, task: 'generate' }).input_references, [
    { type: 'video_url', video_url: { url: 'https://v' } },
    { type: 'image_url', image_url: { url: 'data:c' } },
  ]);
  assert.equal(videoBody({ ...base, task: 'generate' }).task, 'generate');
  const edit = videoBody({ ...base, task: 'edit' });
  assert.deepEqual(Object.keys(edit).sort(), ['input_references', 'model', 'prompt', 'resolution', 'task']);
  assert.ok('duration' in videoBody({ ...base, model: 'google/gemini-omni-1.2-flash', task: 'edit' }));
  assert.equal('task' in videoBody(base), false);
  assert.equal('input_references' in videoBody({ ...base, first_frame: 'data:a' }), false);
});

test('job replies', () => {
  assert.deepEqual(jobState({ status: 'in_progress' }), { state: 'running' });
  assert.deepEqual(jobState({ status: 'completed', unsigned_urls: ['https://openrouter.ai/x.mp4'], usage: { cost: 0.5 } }), {
    state: 'done', url: 'https://openrouter.ai/x.mp4', cost: 0.5,
  });
  assert.deepEqual(jobState({ status: 'failed', error: { message: 'nope' } }), { state: 'failed', error: 'nope' });
  assert.equal(jobState({ status: 'succeeded' }).state, 'failed');
  const face = jobState({ status: 'failed', error: 'InputImageSensitiveContentDetected.PrivacyInformation' });
  assert.ok(face.state === 'failed' && face.error.includes('real person'));
});
