/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Sequence } from '../api/schema.ts';
import { exportPlan } from './exportPlan.ts';
import { clearFrame, covers, INKS, musicFade, newTitle, poseAt, titleKeys, titleLook, titleRows, titleWidth, type Title } from './layers.ts';
import { apply, applyAll, emptySequence, newClip, type Command } from './sequence.ts';

const three = applyAll(
  emptySequence(),
  ['a', 'b', 'c'].map((id, index): Command => ({ op: 'insert_clip', clip: newClip(id, `m${id}`, 0, 48), index })),
);
const into = (seq: Sequence, clip_id: string, kind: 'dissolve' | 'black' | 'flash' | 'slide' | 'wipe' | 'zoom', seconds = 0.5) => apply(seq, { op: 'edit_clip', clip_id, patch: { transition: { kind, seconds } } });
const title = (patch: Partial<Title>): Title => ({ ...newTitle('t', 0, 48), text: 'Rain', ...patch });
const put = (seq: Sequence, patch: Partial<Title>) => apply(seq, { op: 'put_title', title: title(patch) });

test('a transition holds the clip before over the new one, whole at the cut and gone when its time is up', () => {
  for (const kind of ['dissolve', 'slide', 'wipe', 'zoom'] as const) {
    const [cover] = covers(into(three, 'b', kind).primary);
    assert.ok(cover?.kind === 'still' && cover.from === 0);
    assert.equal(poseAt(cover.keys, 47), null, 'not before the cut');
    assert.deepEqual(poseAt(cover.keys, 48), { opacity: 1, x: 0, scale: 1, cut: 0 });
    assert.equal(poseAt(cover.keys, 60), null);
    const last = poseAt(cover.keys, 59.999)!;
    assert.ok(last.opacity < 0.01 || last.x < -0.99 || last.cut > 0.99, `${kind} leaves nothing behind`);
  }
});

test('black is darkest at the cut, and only it or a flash can open a film', () => {
  const [dip] = covers(into(three, 'b', 'black').primary);
  const dark = (frame: number) => poseAt(dip!.keys, frame)?.opacity ?? 0;
  assert.deepEqual([dark(41), dark(45), dark(48), dark(51), dark(54)], [0, 0.5, 1, 0.5, 0]);
  assert.deepEqual(covers(into(three, 'a', 'dissolve').primary), []);
  const [open] = covers(into(three, 'a', 'black').primary);
  assert.deepEqual([open!.keys[0]!.at, open!.keys.at(-1)!.at], [0, 12]);
});

test('a transition is never longer than its clip, and a split leaves the later half without one', () => {
  const short = apply(into(three, 'b', 'dissolve', 1.5), { op: 'trim_clip', clip_id: 'b', source_in: 0, source_out: 10 });
  assert.equal(covers(short.primary)[0]!.keys.at(-1)!.at, 58);
  const split = apply(into(three, 'b', 'dissolve'), { op: 'split_clip', clip_id: 'b', at: 20, new_id: 'b2' });
  assert.deepEqual(split.primary.map((c) => c.transition?.kind), [undefined, 'dissolve', undefined, undefined]);
  assert.deepEqual([clearFrame(three.primary, 1), clearFrame(into(three, 'b', 'dissolve').primary, 1), clearFrame(short.primary, 1)], [48, 60, 57], 'the playhead shows the clip, not the way into it');
  assert.throws(() => into(three, 'b', 'dissolve', 9), /too short or too long/);
});

test('titles stay on their moment when the clips under them move, shrink or go', () => {
  const start = (command: Command, at = 58) => apply(put(three, { start: at }), command).titles![0]!.start;
  assert.equal(start({ op: 'trim_clip', clip_id: 'a', source_in: 0, source_out: 24 }), 34);
  assert.equal(start({ op: 'move_clip', clip_id: 'b', index: 0 }), 10);
  assert.equal(start({ op: 'trim_clip', clip_id: 'b', source_in: 0, source_out: 5 }), 52, 'kept inside its clip');
  assert.equal(start({ op: 'remove_clip', clip_id: 'b' }), 48);
  assert.equal(start({ op: 'split_clip', clip_id: 'b', at: 5, new_id: 'x' }), 58);
  assert.equal(start({ op: 'remove_clip', clip_id: 'c' }, 100), 95);
});

test('a title fades at both ends and stops with the film', () => {
  const keys = titleKeys({ start: 100, frames: 200, fade: true }, 144);
  assert.deepEqual([poseAt(keys, 100)!.opacity, poseAt(keys, 103)!.opacity, poseAt(keys, 120)!.opacity, poseAt(keys, 141)!.opacity, poseAt(keys, 144)], [0, 0.5, 1, 0.5, null]);
  assert.equal(poseAt(titleKeys({ start: 100, frames: 200, fade: false }, 144), 100)!.opacity, 1);
  assert.deepEqual(titleKeys({ start: 144, frames: 10, fade: true }, 144), []);
});

test('titles need words, are changed by id and never hide each other on the strip', () => {
  assert.throws(() => put(three, { text: '  ' }), /Write something/);
  const two = put(put(put(three, {}), { text: 'Sun' }), { id: 'u', start: 40 });
  assert.deepEqual(two.titles!.map((t) => t.text), ['Sun', 'Rain']);
  assert.deepEqual(titleRows([...two.titles!, title({ id: 'v', start: 500 })], 144).map((r) => r.map((t) => [t.id, t.start])), [[['t', 0], ['v', 143]], [['u', 40]]]);
  assert.equal(apply(two, { op: 'remove_title', title_id: 't' }).titles!.length, 1);
});

test('a block of ink carries words that can be read on it', () => {
  for (const { ink, on } of INKS) assert.deepEqual([titleLook({ style: 'block', ink }).ground, titleLook({ style: 'block', ink }).ink], [ink, on]);
  assert.ok(titleWidth('9:16') < 1080 && titleWidth('16:9') < 1920);
});

test('music ends with the film or the song, and comes and goes', () => {
  assert.deepEqual([musicFade({ fade: true }, 0, 10), musicFade({ fade: true }, 0.75, 10), musicFade({ fade: true }, 5, 10), musicFade({ fade: true }, 9.25, 10)], [0, 0.5, 1, 0.5]);
  assert.equal(musicFade({ fade: false }, 0, 10), 1);
  const music = { media_id: 'song-1.mp3', name: 'Rain', seconds: 63, start: 60, volume: 0.5, fade: true };
  const plan = exportPlan(apply(three, { op: 'set_music', music }), {}, { resolution: '720p', quality: 'high' });
  assert.deepEqual(plan.music, { mediaId: 'song-1.mp3', start: 60, length: 3, volume: 0.5, fade: 1.5 });
  assert.throws(() => apply(three, { op: 'set_music', music: { ...music, start: 63 } }), /past the end/);
  assert.equal(apply(apply(three, { op: 'set_music', music }), { op: 'set_music', music: null }).music, undefined);
});

test('the saved film draws titles over transitions', () => {
  const plan = exportPlan(put(into(three, 'b', 'dissolve'), {}), {}, { resolution: '720p', quality: 'high' });
  assert.deepEqual(plan.layers.map((l) => l.kind), ['still', 'title']);
  assert.equal(plan.music, null);
});
