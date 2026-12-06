import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createTransport, MAX_SPEED } from '../../moviecrew/portal/static/edit/transport.js';

const R24 = { num: 24, den: 1 };
const FRAME = 1000 / 24;

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
};

// A manual clock: time moves only when the test advances it.
function fakeClock() {
  let now = 0;
  let nextId = 0;
  const timers = new Map();
  return {
    now: () => now,
    setTimeout(fn, ms) {
      const id = ++nextId;
      timers.set(id, { at: now + Math.max(0, ms), fn, id });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        await flush();
        const due = [...timers.values()].filter((t) => t.at <= end + 1e-9).sort((a, b) => a.at - b.at || a.id - b.id)[0];
        if (!due) break;
        timers.delete(due.id);
        now = Math.max(now, due.at);
        due.fn();
      }
      now = end;
      await flush();
    },
  };
}

// A player that "plays" by presenting one frame per frame period on the
// fake clock, starting with the frame it was cued on. Everything it is
// asked to do is logged with the clock time.
function fakePlayers(clock, log) {
  let count = 0;
  return () => {
    const name = `p${count++}`;
    let timer = null;
    let callback = () => {};
    const player = {
      name,
      url: null,
      position: null, // the frame that would be presented next
      shownFrame: null,
      playing: false,
      visible: false,
      rate: 1,
      volume: null,
      presented: [], // {frame, time, url, visible}
      load(url) {
        if (url === player.url) return;
        player.url = url;
        player.position = null;
        log.push({ player: name, op: 'load', url, time: clock.now() });
      },
      seek(frame) {
        player.position = frame;
        player.shownFrame = frame;
        log.push({ player: name, op: 'seek', frame, url: player.url, time: clock.now() });
        return Promise.resolve();
      },
      cue(frame) {
        player.position = frame;
        player.shownFrame = frame;
        log.push({ player: name, op: 'cue', frame, url: player.url, time: clock.now() });
        return Promise.resolve();
      },
      play() {
        player.playing = true;
        log.push({ player: name, op: 'play', time: clock.now() });
        schedule(0);
        return Promise.resolve();
      },
      pause() {
        if (player.playing) log.push({ player: name, op: 'pause', time: clock.now() });
        player.playing = false;
        if (timer !== null) clock.clearTimeout(timer);
        timer = null;
        if (player.shownFrame !== null) player.position = player.shownFrame;
      },
      setRate(rate) {
        player.rate = rate;
      },
      setVolume(linear, muted) {
        player.volume = { linear, muted };
      },
      setVisible(visible) {
        player.visible = visible;
      },
      onFrame(cb) {
        callback = cb;
      },
    };
    function schedule(delay) {
      timer = clock.setTimeout(() => {
        timer = null;
        if (!player.playing) return;
        const frame = player.position;
        player.shownFrame = frame;
        player.presented.push({ frame, time: clock.now(), url: player.url, visible: player.visible });
        player.position = frame + 1;
        callback({ frame, displayTime: clock.now() });
        if (player.playing) schedule(FRAME / player.rate);
      }, delay);
    }
    return player;
  };
}

function clip(id, media, sourceIn, sourceOut, extra = {}) {
  return { id, takes: [{ media_id: media, source_in: sourceIn, source_out: sourceOut }], active: 0, mute: false, gain_db: 0, ...extra };
}

function seq(primary) {
  return { version: 2, rate: R24, canvas: { aspect_ratio: '16:9', fit: 'contain', resolution: '720p' }, primary, lanes: [] };
}

// a: m1 [10, 34) = timeline 0..23; b: m2 [5, 29) = timeline 24..47
const twoClips = () => seq([clip('a', 'm1', 10, 34), clip('b', 'm2', 5, 29)]);

async function setup(sequence = twoClips(), { resolveSource } = {}) {
  const clock = fakeClock();
  const log = [];
  const players = [];
  const make = fakePlayers(clock, log);
  const transport = createTransport({
    createPlayer: () => {
      const p = make();
      players.push(p);
      return p;
    },
    resolveSource: resolveSource || ((id) => `/proxy/${id}`),
    clock,
  });
  const playheads = [];
  const events = [];
  transport.on('playhead', (f) => playheads.push(f));
  for (const type of ['ended', 'waiting', 'overshoot', 'state']) transport.on(type, (d) => events.push({ type, ...d }));
  transport.setSequence(sequence);
  await flush();
  return { clock, log, players, transport, playheads, events };
}

const visible = (players) => players.find((p) => p.visible);

test('paused seek shows the source frame of the clip under the playhead', async () => {
  const { transport, players, clock } = await setup();
  assert.equal(transport.playhead, 0);
  transport.seek(30);
  await clock.advance(0);
  assert.equal(transport.playhead, 30);
  const shown = visible(players);
  assert.equal(shown.url, '/proxy/m2');
  assert.equal(shown.shownFrame, 11); // 5 + (30 - 24)
  transport.seek(3);
  await clock.advance(0);
  assert.equal(visible(players).url, '/proxy/m1');
  assert.equal(visible(players).shownFrame, 13);
  transport.seek(999);
  await clock.advance(0);
  assert.equal(transport.playhead, 47, 'clamped to the last frame');
  transport.seek(-4);
  assert.equal(transport.playhead, 0);
});

test('play starts from the playhead, not from zero', async () => {
  const { transport, players, clock, playheads, log } = await setup();
  transport.seek(30);
  await clock.advance(0);
  playheads.length = 0;
  transport.play();
  await clock.advance(FRAME * 3 + 1);
  const cues = log.filter((e) => e.op === 'cue' && e.url === '/proxy/m2' && e.time === 0);
  assert.equal(cues.at(-1).frame, 11, 'the playing player was cued at the playhead\'s source frame');
  assert.ok(playheads.every((f) => f >= 30), `never went back: ${playheads}`);
  assert.equal(playheads[0], 31);
  const active = visible(players);
  assert.deepEqual(active.presented.map((p) => p.frame).slice(0, 4), [11, 12, 13, 14]);
  assert.equal(transport.playing, true);
});

test('the preloaded player is cued at the next in-point before the cut, and the swap lands on it', async () => {
  const { transport, players, clock, playheads, log } = await setup();
  transport.play();
  await clock.advance(FRAME * 30);
  const first = players.find((p) => p.presented.some((x) => x.url === '/proxy/m1'));
  const lastOfA = first.presented.find((p) => p.frame === 33);
  assert.ok(lastOfA, 'the last frame of clip a was presented');
  assert.ok(!first.presented.some((p) => p.url === '/proxy/m1' && p.frame >= 34), 'no frame past the out-point');
  const incoming = players.find((p) => p !== first);
  const cue = log.find((e) => e.player === incoming.name && e.op === 'cue' && e.url === '/proxy/m2');
  assert.ok(cue, 'standby was cued on m2');
  assert.equal(cue.frame, 5, 'at clip b\'s in-point');
  assert.ok(cue.time < lastOfA.time, 'cued before the cut');
  const firstOfB = incoming.presented[0];
  assert.equal(firstOfB.frame, 5);
  assert.ok(Math.abs(firstOfB.time - (lastOfA.time + FRAME)) < 1e-6, 'one frame after the last frame of a');
  assert.equal(firstOfB.visible, true);
  assert.equal(first.visible, false);
  // the playhead never skipped or repeated across the cut
  const around = playheads.filter((f) => f >= 20 && f <= 28);
  assert.deepEqual(around, [20, 21, 22, 23, 24, 25, 26, 27, 28]);
});

test('frames presented across a cut are contiguous on the visible player', async () => {
  const sequence = seq([clip('a', 'm1', 0, 6), clip('b', 'm2', 3, 7), clip('c', 'm1', 20, 25)]);
  const { transport, players, clock } = await setup(sequence);
  transport.play();
  await clock.advance(FRAME * 20);
  const shown = players
    .flatMap((p) => p.presented.filter((x) => x.visible).map((x) => ({ ...x })))
    .sort((a, b) => a.time - b.time)
    .map((x) => `${x.url.slice(-2)}:${x.frame}`);
  assert.deepEqual(shown, ['m1:0', 'm1:1', 'm1:2', 'm1:3', 'm1:4', 'm1:5', 'm2:3', 'm2:4', 'm2:5', 'm2:6', 'm1:20', 'm1:21', 'm1:22', 'm1:23', 'm1:24']);
});

test('end of the film stops on the last frame', async () => {
  const { transport, clock, events } = await setup();
  transport.seek(40);
  transport.play();
  await clock.advance(FRAME * 20);
  assert.equal(transport.playing, false);
  assert.equal(transport.playhead, 47);
  assert.ok(events.some((e) => e.type === 'ended' && e.playhead === 47));
  // pressing play at the last frame does not restart from zero
  transport.play();
  await clock.advance(FRAME * 3);
  assert.equal(transport.playhead, 47);
  assert.equal(transport.playing, false);
});

test('seek while playing carries on from the new frame, across clips', async () => {
  const { transport, clock, playheads, players } = await setup();
  transport.play();
  await clock.advance(FRAME * 5);
  transport.seek(40);
  await clock.advance(FRAME * 2 + 1);
  assert.equal(transport.playing, true);
  assert.ok(transport.playhead >= 40 && transport.playhead <= 43, `playhead ${transport.playhead}`);
  assert.equal(visible(players).url, '/proxy/m2');
  assert.ok(playheads.includes(41));
  transport.seek(2);
  await clock.advance(FRAME + 1);
  assert.equal(visible(players).url, '/proxy/m1');
  assert.ok(transport.playhead >= 2 && transport.playhead <= 4);
});

test('a sequence change mid-play keeps the playing picture and moves the playhead with it', async () => {
  const { transport, clock, players } = await setup(seq([clip('a', 'm1', 10, 34), clip('b', 'm2', 5, 29), clip('c', 'm3', 0, 24)]));
  transport.seek(30); // clip b, source 11
  transport.play();
  await clock.advance(FRAME * 2 + 1); // presenting source 13 at timeline 32
  const before = visible(players);
  assert.equal(transport.playhead, 32);
  // clip a is deleted elsewhere: b now starts at 0
  transport.setSequence(seq([clip('b', 'm2', 5, 29), clip('c', 'm3', 0, 24)]));
  assert.equal(transport.playhead, 8);
  assert.equal(transport.playing, true);
  await clock.advance(FRAME * 2 + 1);
  assert.equal(visible(players), before, 'the same player kept playing');
  assert.equal(transport.playhead, 10);
  assert.deepEqual(before.presented.slice(-4).map((p) => p.frame), [12, 13, 14, 15]);
  // the next clip is now c: the standby must have been re-cued for it
  await clock.advance(FRAME * 20);
  assert.ok(players.some((p) => p.presented.some((x) => x.url === '/proxy/m3' && x.frame === 0)));
});

test('a sequence change that removes the playing clip continues from the same timeline frame', async () => {
  const { transport, clock, players } = await setup();
  transport.seek(30);
  transport.play();
  await clock.advance(FRAME * 2 + 1);
  transport.setSequence(seq([clip('a', 'm1', 10, 34), clip('c', 'm3', 100, 150)]));
  await clock.advance(1);
  assert.equal(transport.playing, true);
  assert.equal(visible(players).url, '/proxy/m3');
  assert.ok(transport.playhead >= 32 && transport.playhead <= 34);
  // a change that leaves the playhead past the end stops cleanly
  transport.setSequence(seq([clip('a', 'm1', 10, 20)]));
  await clock.advance(FRAME * 3);
  assert.equal(transport.playing, false);
  assert.equal(transport.playhead, 9);
  transport.setSequence(seq([]));
  await clock.advance(FRAME);
  assert.equal(transport.playhead, 0);
  transport.play();
  assert.equal(transport.playing, false);
});

test('shuttle: L doubles forward speed up to the limit, J reverses, K stops', async () => {
  const { transport, clock, players } = await setup(seq([clip('a', 'm1', 0, 2400)]));
  transport.seek(1000);
  const speeds = [];
  for (let i = 0; i < 5; i++) {
    transport.shuttle(1);
    await clock.advance(1);
    speeds.push(transport.speed);
  }
  assert.deepEqual(speeds, [1, 2, 4, 8, MAX_SPEED]);
  assert.equal(MAX_SPEED, 8);
  assert.equal(visible(players).rate, 8);
  transport.shuttle(0);
  assert.equal(transport.speed, 0);
  assert.equal(transport.playing, false);
  transport.shuttle(-1);
  assert.equal(transport.speed, -1);
  transport.shuttle(-1);
  assert.equal(transport.speed, -2);
  const start = transport.playhead;
  await clock.advance(FRAME * 10 + 1);
  assert.equal(transport.playhead, start - 20, 'reverse at 2x by timed stepping');
  assert.equal(visible(players).shownFrame, start - 20);
  transport.shuttle(1);
  assert.equal(transport.speed, 1, 'L from reverse plays forward at 1x');
  transport.shuttle(0);
});

test('reverse play stops at the first frame', async () => {
  const { transport, clock, events } = await setup();
  transport.seek(5);
  transport.shuttle(-1);
  await clock.advance(FRAME * 10);
  assert.equal(transport.playhead, 0);
  assert.equal(transport.playing, false);
  assert.ok(events.some((e) => e.type === 'ended'));
});

test('mute and gain are passed to the player of each clip', async () => {
  const sequence = seq([clip('a', 'm1', 0, 4, { mute: true }), clip('b', 'm2', 0, 4, { gain_db: 6 }), clip('c', 'm1', 10, 14, { gain_db: -6 })]);
  const { transport, clock, players } = await setup(sequence);
  transport.play();
  await clock.advance(1);
  assert.deepEqual(visible(players).volume, { linear: 1, muted: true });
  await clock.advance(FRAME * 4);
  const b = visible(players);
  assert.equal(b.url, '/proxy/m2');
  assert.equal(b.volume.muted, false);
  assert.ok(Math.abs(b.volume.linear - 1.9953) < 1e-3);
  assert.equal(players.find((p) => p !== b).volume.muted, true, 'the hidden player is silent');
  await clock.advance(FRAME * 4);
  assert.ok(Math.abs(visible(players).volume.linear - 0.5012) < 1e-3);
});

test('toggle and pause keep the playhead where it is', async () => {
  const { transport, clock } = await setup();
  transport.toggle();
  await clock.advance(FRAME * 5 + 1);
  transport.toggle();
  const at = transport.playhead;
  assert.equal(transport.playing, false);
  await clock.advance(FRAME * 5);
  assert.equal(transport.playhead, at);
  transport.play();
  await clock.advance(FRAME + 1);
  assert.ok(transport.playhead >= at);
});

test('step moves by whole frames and pauses', async () => {
  const { transport, clock } = await setup();
  transport.step(1);
  assert.equal(transport.playhead, 1);
  transport.step(10);
  assert.equal(transport.playhead, 11);
  transport.step(-20);
  assert.equal(transport.playhead, 0);
  transport.play();
  await clock.advance(FRAME * 2 + 1);
  transport.step(1);
  assert.equal(transport.playing, false);
});

test('skimming previews a frame without moving the playhead', async () => {
  const { transport, clock, players } = await setup();
  transport.seek(3);
  await clock.advance(0);
  transport.preview(30);
  await clock.advance(0);
  assert.equal(transport.playhead, 3);
  assert.equal(visible(players).url, '/proxy/m2');
  assert.equal(visible(players).shownFrame, 11);
  transport.endPreview();
  await clock.advance(0);
  assert.equal(visible(players).url, '/proxy/m1');
  assert.equal(visible(players).shownFrame, 13);
  transport.previewMedia('m2', 20);
  await clock.advance(0);
  assert.equal(visible(players).shownFrame, 20);
  transport.endPreview();
});

test('playing into a clip whose proxy is not ready stops at the cut and says why', async () => {
  const ready = new Set(['m1']);
  const { transport, clock, events } = await setup(twoClips(), { resolveSource: (id) => (ready.has(id) ? `/proxy/${id}` : null) });
  transport.play();
  await clock.advance(FRAME * 30);
  assert.equal(transport.playing, false);
  assert.equal(transport.playhead, 24);
  assert.ok(events.some((e) => e.type === 'waiting' && e.mediaId === 'm2'));
  ready.add('m2');
  transport.sourcesChanged();
  transport.play();
  await clock.advance(FRAME * 2 + 1);
  assert.equal(transport.playing, true);
  assert.ok(transport.playhead > 24);
});

test('a missed frame callback past the out-point is reported as an overshoot and still cuts', async () => {
  const { transport, clock, players, events } = await setup();
  transport.seek(20);
  transport.play();
  await clock.advance(FRAME * 2 + 1); // presented 30, 31, 32 of m1
  const a = visible(players);
  // simulate a callback that skipped frame 33 entirely
  a.position = 34;
  await clock.advance(FRAME * 3);
  assert.ok(events.some((e) => e.type === 'overshoot' && e.frames === 1));
  assert.equal(visible(players).url, '/proxy/m2');
  assert.ok(transport.playhead >= 24);
});
