/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';

import { clipStarts, jobIndex, locate, pendingJobs, plannedShots, span, timecode, toFrames, toSeconds } from './timeline.ts';

const rate = { num: 24, den: 1 };
const clip = (id: string, a: number, b: number, media = `m-${id}`) => ({
  id, takes: [{ media_id: media, source_in: a, source_out: b }], active: 0, mute: false, gain_db: 0, story_shot: '',
});
const primary = [clip('a', 0, 48), clip('b', 12, 36)];

test('frames and seconds convert at the sequence rate', () => {
  assert.equal(toSeconds(48, rate), 2);
  assert.equal(toFrames(1.5, { num: 30000, den: 1001 }), 45);
});

test('clips start where the one before ends', () => {
  assert.deepEqual(clipStarts(primary), { starts: [0, 48], total: 72 });
});

test('locate finds the clip and media frame under the playhead', () => {
  assert.deepEqual(locate(primary, 50), { index: 1, clip: primary[1], offset: 2, mediaFrame: 14 });
  assert.equal(locate(primary, 72), null);
});

test('timecode prints minutes and hours', () => {
  assert.equal(timecode(5.9), '0:05');
  assert.equal(timecode(125), '2:05');
  assert.equal(timecode(3725), '1:02:05');
});

test('span gives the trimmed range in seconds', () => {
  assert.deepEqual(span(primary[1]!, rate), { video_id: 'm-b', start: 0.5, end: 1.5 });
});

test('planned shots follow the render order and use the written prompt', () => {
  const detail = {
    id: 'f', status: 'complete',
    project: {
      title: 'T', logline: '',
      scenes: [{ id: 's1', shots: [{ id: 'x', description: 'wide' }, { id: 'y', description: 'close' }] }],
      render_plan: { order: ['y', 'x'], intents: [{ shot_id: 'y', description: 'Close on her eyes' }] },
    },
  };
  assert.deepEqual(plannedShots(detail as never), [{ id: 'y', prompt: 'Close on her eyes' }, { id: 'x', prompt: 'wide' }]);
});

test('pending jobs are placed generations still running or failed', () => {
  const items = [
    { id: '1', kind: 'video', status: 'running', place: { mode: 'after', clip_id: 'a' }, created: 2 },
    { id: '2', kind: 'video', status: 'complete', place: { mode: 'append', clip_id: '' }, placed_clip_id: 'gen-2' },
    { id: '3', kind: 'video', status: 'failed', place: { mode: 'before', clip_id: 'a' }, created: 1 },
    { id: '4', kind: 'video', status: 'running' },
    { id: '5', kind: 'video', status: 'failed', place: { mode: 'append', clip_id: '' } },
  ];
  const jobs = pendingJobs(items as never, new Set(['5']));
  assert.deepEqual(jobs.map((j) => [j.item.id, j.state]), [['3', 'failed'], ['1', 'running']]);
  assert.equal(jobIndex(jobs[1]!, primary), 1);
  assert.equal(jobIndex(jobs[0]!, primary), 0);
});

test('strip layout leaves room for pending jobs without giving them time', async () => {
  const { layoutStrip, frameAtX, xAtFrame } = await import('./timeline.ts');
  const job = { item: { id: 'j', kind: 'video', status: 'running', place: { mode: 'after', clip_id: 'a' } }, state: 'running' as const };
  const { segments, width, total } = layoutStrip(primary, [job as never], 1, 30);
  assert.deepEqual(segments.map((s) => [s.kind, s.x, s.width]), [['clip', 0, 48], ['job', 48, 30], ['clip', 78, 24]]);
  assert.equal(width, 102);
  assert.equal(total, 72);
  assert.equal(frameAtX(segments, 60, total), 48);
  assert.equal(frameAtX(segments, 80, total), 50);
  assert.equal(xAtFrame(segments, 50), 80);
  assert.equal(xAtFrame(segments, 72), 102);
});
