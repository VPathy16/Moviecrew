import { test } from 'node:test';
import assert from 'node:assert/strict';

import * as m from '../../moviecrew/portal/static/edit/model.js';

const R24 = { num: 24, den: 1 };
const NTSC = { num: 30000, den: 1001 };

function clip(id, media, sourceIn, sourceOut, extra = {}) {
  return { id, takes: [{ media_id: media, source_in: sourceIn, source_out: sourceOut }], active: 0, mute: false, gain_db: 0, ...extra };
}

function seq(primary, rate = R24, lanes = []) {
  return { version: 2, rate, canvas: { aspect_ratio: '16:9', fit: 'contain', resolution: '720p' }, primary, lanes };
}

// a: 24 frames, b: 12 frames, c: 30 frames  -> starts 0, 24, 36; duration 66
const film = seq([clip('a', 'm1', 10, 34), clip('b', 'm2', 0, 12), clip('c', 'm1', 40, 70)]);

test('parseRate reduces and rejects', () => {
  assert.deepEqual(m.parseRate('24'), { num: 24, den: 1 });
  assert.deepEqual(m.parseRate('48/2'), { num: 24, den: 1 });
  assert.deepEqual(m.parseRate('30000/1001'), NTSC);
  for (const bad of ['', '0', '24/0', 'abc', '-24', '24.5']) assert.throws(() => m.parseRate(bad));
});

test('rateText is what the proxy routes take', () => {
  assert.equal(m.rateText(R24), '24');
  assert.equal(m.rateText(NTSC), '30000/1001');
});

test('seconds to frames rounds half up like FrameRate.to_frames', () => {
  assert.equal(m.secondsToFrames(1 / 16, R24), 2); // exactly 1.5 frames
  assert.equal(m.secondsToFrames(0.02, R24), 0); // 0.48
  assert.equal(m.secondsToFrames(2.002, R24), 48); // 48.048
  assert.equal(m.secondsToFrames(1.001, NTSC), 30);
  assert.equal(m.secondsToFrames(0, NTSC), 0);
  assert.equal(m.framesToSeconds(48, R24), 2);
  assert.ok(Math.abs(m.framesToSeconds(30, NTSC) - 1.001) < 1e-12);
});

test('proxyFrameCount matches proxy.proxy_frame_count', () => {
  assert.equal(m.proxyFrameCount(2.002, R24), 48);
  assert.equal(m.proxyFrameCount(2.002, NTSC), 60);
  assert.equal(m.proxyFrameCount(1 / 48, R24), 1); // half a frame rounds up
  assert.equal(m.proxyFrameCount(0.001, R24), 1); // never zero
  assert.equal(m.proxyFrameCount(5, R24), 120);
});

test('media time round trips to the same frame at 24 and 30000/1001', () => {
  for (const rate of [R24, NTSC, { num: 24000, den: 1001 }, { num: 60000, den: 1001 }]) {
    for (let n = 0; n < 200000; n += 997) {
      assert.equal(m.positionToFrame(m.frameToMediaTime(n, rate), rate), n, `centre of ${n}`);
      assert.equal(m.positionToFrame(m.frameToCueTime(n, rate), rate), n, `cue of ${n}`);
      // rVFC reports the frame's own timestamp n/fps
      assert.equal(m.presentedTimeToFrame((n * rate.den) / rate.num, rate), n, `pts of ${n}`);
    }
  }
});

test('frame length in milliseconds', () => {
  assert.ok(Math.abs(m.frameMs(R24) - 41.6666667) < 1e-6);
  assert.ok(Math.abs(m.frameMs(NTSC) - 33.3666667) < 1e-6);
});

test('pixels: a frame owns [f*ppf, (f+1)*ppf), edges round', () => {
  assert.equal(m.frameToPx(10, 4), 40);
  assert.equal(m.pxToFrame(40, 4), 10);
  assert.equal(m.pxToFrame(43.9, 4), 10);
  assert.equal(m.pxToFrame(44, 4), 11);
  assert.equal(m.pxToBoundary(41.9, 4), 10);
  assert.equal(m.pxToBoundary(42.1, 4), 11);
  assert.equal(m.pxToBoundary(-6.1, 4), -2);
});

test('timecode at 24 fps', () => {
  assert.equal(m.formatTimecode(0, R24), '00:00:00:00');
  assert.equal(m.formatTimecode(23, R24), '00:00:00:23');
  assert.equal(m.formatTimecode(24, R24), '00:00:01:00');
  assert.equal(m.formatTimecode(24 * 61 + 5, R24), '00:01:01:05');
  assert.equal(m.formatTimecode(24 * 3600 + 1, R24), '01:00:00:01');
  assert.equal(m.formatTimecode(-25, R24), '-00:00:01:01');
});

test('timecode at 30000/1001 is non-drop with a base of 30', () => {
  assert.equal(m.timecodeBase(NTSC), 30);
  assert.equal(m.timecodeBase({ num: 24000, den: 1001 }), 24);
  assert.equal(m.formatTimecode(29, NTSC), '00:00:00:29');
  assert.equal(m.formatTimecode(30, NTSC), '00:00:01:00');
  // Frame 1800 is labelled one minute although 60.06 s have elapsed (non-drop).
  assert.equal(m.formatTimecode(1800, NTSC), '00:01:00:00');
  // One real hour at 29.97 is 107892 frames: labelled 3.6 s short.
  assert.equal(m.formatTimecode(107892, NTSC), '00:59:56:12');
  // Labels are contiguous: no frame numbers are skipped at minute boundaries.
  assert.equal(m.formatTimecode(1799, NTSC), '00:00:59:29');
  assert.equal(m.formatTimecode(1801, NTSC), '00:01:00:01');
});

test('starts, duration and layout', () => {
  assert.deepEqual(m.clipStarts(film), [0, 24, 36]);
  assert.equal(m.duration(film), 66);
  assert.equal(m.lastFrame(film), 65);
  assert.equal(m.duration(seq([])), 0);
  assert.equal(m.lastFrame(seq([])), 0);
  const items = m.layout(film);
  assert.deepEqual(items.map((i) => [i.id, i.start, i.length, i.end]), [['a', 0, 24, 24], ['b', 24, 12, 36], ['c', 36, 30, 66]]);
});

test('layout previews a trim without changing the sequence', () => {
  const before = JSON.stringify(film);
  const items = m.layout(film, { b: { source_in: 0, source_out: 5 } });
  assert.deepEqual(items.map((i) => [i.start, i.length]), [[0, 24], [24, 5], [29, 30]]);
  assert.equal(JSON.stringify(film), before);
});

test('the active take decides the length', () => {
  const audition = { id: 'x', takes: [{ media_id: 'm1', source_in: 0, source_out: 10 }, { media_id: 'm2', source_in: 5, source_out: 50 }], active: 1, mute: false, gain_db: 0 };
  const s = seq([audition, clip('y', 'm1', 0, 4)]);
  assert.equal(m.clipLength(audition), 45);
  assert.deepEqual(m.clipStarts(s), [0, 45]);
  assert.deepEqual(m.clipAt(s, 0).sourceFrame, 5);
  assert.deepEqual(m.primaryMediaIds(s).sort(), ['m1', 'm2']);
});

test('clipAt maps timeline frames to clip and source frame, half-open', () => {
  assert.equal(m.clipAt(film, -1), null);
  assert.equal(m.clipAt(film, 66), null);
  assert.equal(m.clipAt(film, 1.5), null);
  let hit = m.clipAt(film, 0);
  assert.deepEqual([hit.index, hit.clip.id, hit.start, hit.sourceFrame], [0, 'a', 0, 10]);
  hit = m.clipAt(film, 23);
  assert.deepEqual([hit.clip.id, hit.sourceFrame], ['a', 33]);
  hit = m.clipAt(film, 24);
  assert.deepEqual([hit.clip.id, hit.sourceFrame], ['b', 0]);
  hit = m.clipAt(film, 65);
  assert.deepEqual([hit.clip.id, hit.sourceFrame], ['c', 69]);
  assert.equal(m.clipIndex(film, 'c'), 2);
  assert.equal(m.clipIndex(film, 'zz'), -1);
});

test('lanes are ignored by every derivation', () => {
  const lanes = [{ id: 'l1', kind: 'music', name: 'Music', clips: [{ id: 'mc', media_id: 'song', source_in: 0, source_out: 9999, anchor_id: null, offset: 0, gain_db: 0, fade_in: 0, fade_out: 0, mute: false }] }];
  const withLanes = seq(film.primary, R24, lanes);
  assert.equal(m.duration(withLanes), 66);
  assert.deepEqual(m.primaryMediaIds(withLanes).sort(), ['m1', 'm2']);
  assert.equal(m.clipAt(withLanes, 70), null);
});

test('clampFrame keeps the playhead on a frame of the film', () => {
  assert.equal(m.clampFrame(film, -5), 0);
  assert.equal(m.clampFrame(film, 100), 65);
  assert.equal(m.clampFrame(film, 12.4), 12);
  assert.equal(m.clampFrame(seq([]), 10), 0);
});

test('previous and next cut', () => {
  assert.deepEqual(m.cutPoints(film), [0, 24, 36, 65]);
  assert.equal(m.nextCut(film, 0), 24);
  assert.equal(m.nextCut(film, 24), 36);
  assert.equal(m.nextCut(film, 40), 65);
  assert.equal(m.nextCut(film, 65), 65);
  assert.equal(m.previousCut(film, 65), 36);
  assert.equal(m.previousCut(film, 36), 24);
  assert.equal(m.previousCut(film, 30), 24);
  assert.equal(m.previousCut(film, 0), 0);
});

test('blade target only strictly inside a clip', () => {
  assert.equal(m.bladeTarget(film, 0), null);
  assert.equal(m.bladeTarget(film, 24), null);
  assert.equal(m.bladeTarget(film, 66), null);
  assert.deepEqual(m.bladeTarget(film, 25), { clip_id: 'b', frame: 25 });
  assert.deepEqual(m.bladeTarget(film, 65), { clip_id: 'c', frame: 65 });
});

test('insertion point at the playhead', () => {
  assert.deepEqual(m.insertionPoint(film, 0), { index: 0, split: null });
  assert.deepEqual(m.insertionPoint(film, 24), { index: 1, split: null });
  assert.deepEqual(m.insertionPoint(film, 30), { index: 2, split: { clip_id: 'b', frame: 30 } });
  assert.deepEqual(m.insertionPoint(film, 66), { index: 3, split: null });
  assert.deepEqual(m.insertionPoint(seq([]), 0), { index: 0, split: null });
});

test('drag boundary and move index', () => {
  // midpoints: a 12, b 30, c 51
  assert.equal(m.boundaryAt(film, 0), 0);
  assert.equal(m.boundaryAt(film, 11), 0);
  assert.equal(m.boundaryAt(film, 12), 1);
  assert.equal(m.boundaryAt(film, 35), 2);
  assert.equal(m.boundaryAt(film, 60), 3);
  assert.equal(m.boundaryFrame(film, 0), 0);
  assert.equal(m.boundaryFrame(film, 2), 36);
  assert.equal(m.boundaryFrame(film, 3), 66);
  // dropping a clip next to itself is no move
  assert.equal(m.moveIndex(1, 1), null);
  assert.equal(m.moveIndex(1, 2), null);
  assert.equal(m.moveIndex(0, 3), 2); // a to the end
  assert.equal(m.moveIndex(2, 0), 0); // c to the start
  assert.equal(m.moveIndex(0, 2), 1);
});

test('trim range: whole frames, one frame minimum, inside the source', () => {
  const take = { media_id: 'm1', source_in: 10, source_out: 34 };
  assert.deepEqual(m.trimRange(take, 'in', 5, 100), { source_in: 15, source_out: 34 });
  assert.deepEqual(m.trimRange(take, 'in', -50, 100), { source_in: 0, source_out: 34 });
  assert.deepEqual(m.trimRange(take, 'in', 500, 100), { source_in: 33, source_out: 34 });
  assert.deepEqual(m.trimRange(take, 'out', 10, 40), { source_in: 10, source_out: 40 });
  assert.deepEqual(m.trimRange(take, 'out', -100, 40), { source_in: 10, source_out: 11 });
  assert.deepEqual(m.trimRange(take, 'out', 1000, undefined), { source_in: 10, source_out: 1034 });
});

test('gain, aspect and new clip payloads', () => {
  assert.equal(m.gainToLinear(0), 1);
  assert.ok(Math.abs(m.gainToLinear(6) - 1.99526) < 1e-4);
  assert.ok(Math.abs(m.gainToLinear(-20) - 0.1) < 1e-12);
  assert.equal(m.aspectValue('9:16'), 9 / 16);
  assert.equal(m.aspectValue('nonsense'), 16 / 9);
  assert.deepEqual(m.newClip('id1', 'm9', 48), {
    id: 'id1', takes: [{ media_id: 'm9', source_in: 0, source_out: 48 }], active: 0, mute: false, gain_db: 0,
  });
});

test('nothing in the model mutates its input', () => {
  const frozen = structuredClone(film);
  deepFreeze(frozen);
  m.layout(frozen, { a: { source_in: 11, source_out: 20 } });
  m.clipAt(frozen, 30);
  m.cutPoints(frozen);
  m.insertionPoint(frozen, 30);
  m.boundaryAt(frozen, 30);
  m.trimRange(frozen.primary[0].takes[0], 'in', 3, 100);
});

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

test('transition spans fit the clips, and fades are previewed as a veil', async () => {
  const { transitionSpans, fadeLevel, scenes } = await import('../../moviecrew/portal/static/edit/model.js');
  const clip = (id, frames, extra = {}) => ({ id, takes: [{ media_id: 'm', source_in: 0, source_out: frames }], active: 0, mute: false, gain_db: 0, ...extra });
  const sequence = { rate: { num: 24, den: 1 }, primary: [
    clip('a', 24, { transition: 'dissolve', transition_frames: 6 }),
    clip('b', 24, { scene: 'Rain' }),
    clip('c', 24, { transition: 'fade', transition_frames: 8, scene: 'Night' }),
  ] };
  const spans = transitionSpans(sequence);
  assert.deepEqual(spans[0], { fade_in: 6, fade_out: 0, dissolve: 0 });
  assert.equal(spans[1].fade_out, 8);
  assert.equal(spans[2].fade_in, 8);
  assert.equal(fadeLevel(sequence, 0), 1);
  assert.equal(fadeLevel(sequence, 30), 0);
  assert.equal(fadeLevel(sequence, 47), 1);
  assert.equal(fadeLevel(sequence, 48), 1);
  assert.equal(fadeLevel(sequence, 60), 0);
  assert.deepEqual(scenes(sequence).map((s) => [s.frame, s.name]), [[24, 'Rain'], [48, 'Night']]);
});
