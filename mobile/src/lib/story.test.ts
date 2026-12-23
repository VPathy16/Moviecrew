/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  jsonSchema, landing, neighbour, outlineSchema, outlineRequest, plannedShots, shotListSchema, shotsRequest, startsFresh, storyFrom, videoPrompt, whereToMake,
  withShot, withShots, type FilmBrief,
} from './story.ts';

const ids = () => {
  let n = 0;
  return () => `id${++n}`;
};
const brief: FilmBrief = {
  logline: 'A tea seller finds a portal.', language: 'Tamil', minutes: 1, aspect_ratio: '16:9',
  genre: { label: 'Fantasy', writer: 'Wonder.' }, format: { id: 'short', label: 'Short film', tagline: 'A complete story' },
  director: { label: 'Quiet Realism', look: 'Natural light.', pacing: 'Slow.' },
};
const outline = {
  title: ' The Portal ', look: 'Soft grain', characters: [{ id: 'meera', name: 'Meera', description: 'Sixty, green cotton sari' }],
  locations: [{ id: 'stall', name: 'Stall', description: 'A tin-roofed tea stall' }],
  scenes: [
    { title: 'Rain', summary: 'Meera pours tea.', setting: 'Night, rain', location_id: 'stall', character_ids: ['meera', 'ghost'], seconds: 10.4 },
    { title: 'Light', summary: 'The wall opens.', setting: 'Night', location_id: 'stall', character_ids: ['meera'], seconds: 20 },
  ],
};
const shot = (summary: string, extra: object = {}) => ({
  summary, prompt: `${summary} slowly`, character_ids: ['meera'], seconds: 6, line: '', speaker_id: '', sound: 'rain', continues: true, ending: 'Meera at the wall', ...extra,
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

test('the video prompt stands on its own and quotes the line', () => {
  let s = story();
  const speaking = videoPrompt(s, plannedShots(s)[1]!, 'Tamil');
  assert.match(speaking, /^Turns slowly\nMeera: Sixty, green cotton sari\.\nA tin-roofed tea stall\. Night, rain\.\nSoft grain\.\nMeera says in Tamil: “யார் அது\?”/);
  assert.match(videoPrompt(s, plannedShots(s)[0]!, 'Tamil'), /Nobody speaks\.$/);
  s = withShot(s, plannedShots(s)[1]!.shot.id, { line: '' });
  assert.match(videoPrompt(s, plannedShots(s)[1]!, 'Tamil'), /Nobody speaks\.$/);
});
