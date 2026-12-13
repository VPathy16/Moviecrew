import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createLaneAudio } from '../../moviecrew/portal/static/edit/lane-audio.js';

const R24 = { num: 24, den: 1 };

function fakeTransport() {
  const listeners = new Map();
  return {
    playhead: 0,
    speed: 0,
    get playing() {
      return this.speed !== 0;
    },
    on(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    emit(type, detail) {
      for (const fn of listeners.get(type) || []) fn(detail);
    },
    move(frame, speed = this.speed) {
      this.playhead = frame;
      this.speed = speed;
      this.emit('state', { playing: speed !== 0, speed });
      this.emit('playhead', frame);
    },
  };
}

function fakeElement() {
  return {
    paused: true,
    currentTime: 0,
    volume: 1,
    playbackRate: 1,
    src: '',
    play() {
      this.paused = false;
      return Promise.resolve();
    },
    pause() {
      this.paused = true;
    },
    removeAttribute() {},
  };
}

function film(laneClips) {
  return {
    rate: R24,
    primary: [{ id: 'a', takes: [{ media_id: 'v', source_in: 0, source_out: 48 }], active: 0, mute: false, gain_db: 0 }],
    lanes: [{ id: 'L', kind: 'music', name: 'Music', clips: laneClips }],
  };
}

function laneClip(extra) {
  return { id: 'x', media_id: 's', source_in: 24, source_out: 72, anchor_id: 'a', offset: 12, gain_db: 0, fade_in: 0, fade_out: 0, mute: false, ...extra };
}

function setup(clips) {
  const transport = fakeTransport();
  const elements = [];
  const sequence = film(clips);
  const audio = createLaneAudio({
    transport,
    media: { fileUrl: (id) => `/media/${id}` },
    getSequence: () => sequence,
    createElement: () => {
      const element = fakeElement();
      elements.push(element);
      return element;
    },
  });
  return { transport, elements, audio };
}

test('a lane clip sounds only while the playhead is inside it, from the matching source time', () => {
  const { transport, elements, audio } = setup([laneClip()]);
  transport.move(0, 1);
  assert.deepEqual(audio.sounding, []);
  transport.move(24, 1); // 12 frames into the clip: source frame 36 = 1.5 s
  assert.deepEqual(audio.sounding, ['x']);
  assert.equal(elements[0].src, '/media/s');
  assert.equal(elements[0].currentTime, 1.5);
  transport.move(60, 1); // past its end (12 + 48)
  assert.deepEqual(audio.sounding, []);
});

test('pausing or playing backwards silences lanes; speed carries over', () => {
  const { transport, elements, audio } = setup([laneClip()]);
  transport.move(20, 2);
  assert.equal(elements[0].playbackRate, 2);
  transport.move(20, 0);
  assert.deepEqual(audio.sounding, []);
  transport.move(20, -1);
  assert.deepEqual(audio.sounding, []);
});

test('muted clips stay silent; gain and fades set the volume', () => {
  const muted = setup([laneClip({ mute: true })]);
  muted.transport.move(20, 1);
  assert.deepEqual(muted.audio.sounding, []);

  const quiet = setup([laneClip({ gain_db: -20, fade_in: 10 })]);
  quiet.transport.move(30, 1); // past the fade: just the gain
  assert.ok(Math.abs(quiet.elements[0].volume - 0.1) < 1e-9);
  quiet.transport.move(13, 1); // inside the fade: quieter still
  assert.ok(quiet.elements[0].volume < 0.1);
});
