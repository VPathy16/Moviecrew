/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  dressed, jsonSchema, landing, neighbour, outlineSchema, outlineRequest, plannedShots, shotListSchema, shotsRequest, startsFresh, storyFrom, storyParts, upToDate, videoPrompt, whereToMake,
  withShot, withShots, type FilmBrief, type Shot,
} from './story.ts';

const ids = () => {
  let n = 0;
  return () => `id${++n}`;
};
const brief: FilmBrief = {
  logline: 'A tea seller finds a portal.', language: 'Tamil', minutes: 1, aspect_ratio: '16:9',
  genre: { label: 'Fantasy', writer: 'Wonder.' }, format: { id: 'short', label: 'Short film', tagline: 'A complete story' },
  director: { label: 'Quiet Realism', look: 'Natural light.', pacing: 'Slow.' }, cast: [],
};
const outline = {
  title: ' The Portal ', look: 'Soft grain', characters: [{ id: 'meera', name: 'Meera', description: 'Sixty, green cotton sari' }],
  locations: [{ id: 'stall', name: 'Stall', description: 'A tin-roofed tea stall' }],
  objects: [{ id: 'kettle', name: 'Kettle', description: 'A dented brass kettle' }],
  scenes: [
    { title: 'Rain', summary: 'Meera pours tea.', setting: 'Night, rain', location_id: 'stall', character_ids: ['meera', 'ghost'], seconds: 10.4 },
    { title: 'Light', summary: 'The wall opens.', setting: 'Night', location_id: 'stall', character_ids: ['meera'], seconds: 20 },
  ],
};
const shot = (summary: string, extra: object = {}) => ({
  summary, framing: 'Medium shot', staging: 'Meera near on the left, facing right', prompt: `${summary} slowly`, camera: 'holds still', light: 'One bulb above left', character_ids: ['meera'], object_ids: [] as string[], seconds: 6, line: '', speaker_id: '', sound: 'rain', continues: true, ending: 'Meera at the wall', ...extra,
});
const story = () => {
  const id = ids();
  let s = storyFrom(outline, id, 0.1);
  s = withShots(s, s.scenes[0]!.id, { shots: [shot('Pours', { continues: false }), shot('Turns', { line: 'யார் அது?', speaker_id: 'meera' })] }, 'short', id, 0.05);
  return withShots(s, s.scenes[1]!.id, { shots: [shot('Glows', { continues: false, seconds: 40 })] }, 'short', id, 0.05);
};

test('schemas use only what the API accepts', () => {
  for (const schema of [outlineSchema, shotListSchema]) {
    const text = JSON.stringify(jsonSchema(schema));
    for (const word of ['minItems', 'maxItems', 'minLength', 'minimum', 'maximum', 'pattern', '$schema', 'nullable']) assert.ok(!text.includes(`"${word}"`), word);
    const objects = text.match(/"type":"object"/g)!.length;
    assert.equal(text.match(/"additionalProperties":false/g)!.length, objects);
  }
});

test('a story keeps known people, whole seconds and running cost', () => {
  const s = story();
  assert.equal(s.title, 'The Portal');
  assert.deepEqual(s.scenes[0]!.character_ids, ['meera']);
  assert.equal(s.scenes[0]!.seconds, 10);
  assert.equal(s.scenes[1]!.shots![0]!.seconds, 12);
  assert.ok(Math.abs(s.cost_usd - 0.2) < 1e-9);
  assert.throws(() => storyFrom({ ...outline, scenes: [] }, ids(), 0));
});

test('requests carry the picks, and a scene picks up from the one before', () => {
  assert.match(outlineRequest(brief).user, /60 seconds[\s\S]*Fantasy[\s\S]*Quiet Realism[\s\S]*Tamil/);
  assert.match(outlineRequest({ ...brief, language: 'No dialogue' }).user, /Nobody speaks/);
  const s = story();
  assert.ok(!shotsRequest(brief, s, s.scenes[0]!.id).user.includes('ended with'));
  assert.match(shotsRequest(brief, s, s.scenes[1]!.id).user, /ended with: Meera at the wall/);
});

test('an extension takes the next planned shot unless it is made', () => {
  const p = plannedShots(story());
  const [a, b, c] = p.map((x) => x.shot.id);
  assert.equal(neighbour(p, a, 'after', new Set([a!]))?.shot.id, b);
  assert.equal(neighbour(p, a, 'after', new Set([a!, b!])), null);
  assert.equal(neighbour(p, a, 'before', new Set()), null);
  assert.equal(neighbour(p, '', 'after', new Set()), null);
  assert.equal(p[2]!.sceneNumber, 2);
  assert.equal(startsFresh(p, b!, a), false);
  assert.equal(startsFresh(p, c!, b), true);
  assert.equal(startsFresh(p, b!, undefined), true);
});

test('a planned shot goes beside the planned shots already on the timeline', () => {
  const p = plannedShots(story());
  const [a, b, c] = p.map((x) => x.shot.id) as [string, string, string];
  const clip = (id: string, story_shot: string) => ({ id, story_shot });
  assert.deepEqual(whereToMake(p, [], a), { mode: 'first', clip: '' });
  assert.deepEqual(whereToMake(p, [clip('1', a), clip('3', c)], b), { mode: 'after', clip: '1' });
  assert.deepEqual(whereToMake(p, [clip('2', b)], a), { mode: 'before', clip: '2' });
  assert.deepEqual(whereToMake(p, [clip('x', '')], b), { mode: 'after', clip: 'x' });
});

test('shots that finish out of order still land in story order', () => {
  const p = plannedShots(story());
  const [a, b, c] = p.map((x) => x.shot.id) as [string, string, string];
  const clip = (id: string, story_shot: string) => ({ id, story_shot });
  const after = (clip_id: string) => ({ mode: 'after' as const, clip_id });
  const append = { mode: 'append' as const, clip_id: '' };
  assert.deepEqual(landing(p, [clip('1', a), clip('2', b)], c, after('1')), after('2'));
  assert.deepEqual(landing(p, [clip('1', a), clip('3', c)], b, after('1')), after('1'));
  assert.deepEqual(landing(p, [clip('1', a), clip('x', '')], c, after('1')), after('1'));
  assert.deepEqual(landing(p, [clip('2', b)], a, append), { mode: 'before', clip_id: '2' });
  assert.deepEqual(landing(p, [], a, append), append);
  assert.deepEqual(landing(p, [clip('1', a)], undefined, append), append);
});

test('with no picture the video prompt sets the scene, blocking and light first', () => {
  const s = story();
  const speaking = videoPrompt(s, plannedShots(s)[1]!, 'Tamil', { pictured: [] });
  assert.equal(
    speaking,
    'Medium shot. Meera near on the left, facing right.\nTurns slowly\nCamera: holds still.\nOne bulb above left.\nMeera: Sixty, green cotton sari.\nA tin-roofed tea stall. Night, rain.\nSoft grain.\nMeera says in Tamil: “யார் அது?”\nSound: rain.',
  );
  assert.doesNotMatch(videoPrompt(s, plannedShots(s)[1]!, 'Tamil', { pictured: ['meera', 'stall'] }), /sari|tin-roofed/);
});

test('from a picture the video prompt says only what changes', () => {
  let s = story();
  assert.equal(videoPrompt(s, plannedShots(s)[0]!, 'Tamil', 'picture'), 'Pours slowly\nCamera: holds still.\nNobody speaks.\nSound: rain.');
  s = withShot(s, plannedShots(s)[1]!.shot.id, { camera: '' });
  assert.equal(videoPrompt(s, plannedShots(s)[1]!, 'Tamil', 'picture'), 'Turns slowly\nMeera says in Tamil: “யார் அது?”\nSound: rain.');
  const two = { ...plannedShots(s)[0]!, shot: { ...plannedShots(s)[0]!.shot, character_ids: ['meera', 'ravi'] } };
  assert.match(videoPrompt(s, two, 'Tamil', 'picture'), /^Meera near on the left, facing right\./);
});

test('the cast reaches Claude, and the library decides how they look', () => {
  const cast = [{ ref: 'meera', kind: 'person' as const, name: 'Meera', look: '' }, { ref: 'kettle', kind: 'object' as const, name: 'Kettle', look: 'Blue enamel' }];
  assert.match(outlineRequest({ ...brief, cast }).user, /Already cast:\n- in characters: meera: Meera\. No description\.\n- in objects: kettle: Kettle\. Blue enamel$/);
  assert.ok(!outlineRequest(brief).user.includes('Already cast'));
  let s = story();
  s = { ...s, scenes: s.scenes.map((x) => ({ ...x, shots: x.shots!.map((y) => ({ ...y, object_ids: ['kettle'] })) })) };
  const words = videoPrompt(dressed(s, cast), plannedShots(s)[0]!, 'Tamil', { pictured: [] });
  assert.ok(!words.includes('sari'));
  assert.match(words, /Pours slowly[\s\S]*\nKettle: Blue enamel\.\nA tin-roofed/);
  assert.match(shotsRequest({ ...brief, cast }, s, s.scenes[0]!.id).user, /- kettle: Kettle\. Blue enamel/);
});

test('a planned shot names the parts it shows, and older stories still open', () => {
  const s = story();
  assert.deepEqual(storyParts(s, plannedShots(s)[0]!).map((p) => [p.ref, p.inShot]), [['meera', true], ['stall', true], ['kettle', false]]);
  const { objects: _gone, ...old } = s;
  assert.deepEqual(upToDate(old as typeof s).objects, []);
  assert.deepEqual(upToDate(old as typeof s).scenes[0]!.shots![0]!.object_ids, []);
  const { staging: _s, framing: _f, camera: _c, light: _l, ...early } = s.scenes[0]!.shots![0]!;
  const opened = upToDate({ ...s, scenes: [{ ...s.scenes[0]!, shots: [early as Shot] }] });
  assert.equal(videoPrompt(opened, plannedShots(opened)[0]!, 'Tamil', 'picture'), 'Pours slowly\nNobody speaks.\nSound: rain.');
});
