import importlib
import json
import shutil
import subprocess
import threading
import uuid
from array import array

import pytest
from fastapi.testclient import TestClient
from moviecrew import projects
from moviecrew.crew import MovieCrew
from moviecrew.mock import MockLLMClient
from moviecrew.image import MockImageProvider
from moviecrew.studio import StudioSession, Stage
from moviecrew.render import FakeRenderClient
from moviecrew.sequence import Sequence, duration, from_legacy_cut, to_legacy_cut
from moviecrew.portal import film_workflow as flow
from moviecrew.portal import proxy
from moviecrew.portal import sequences

portal = importlib.import_module('moviecrew.portal.app')

needs_ffmpeg = pytest.mark.skipif(not shutil.which('ffmpeg') or not shutil.which('ffprobe'), reason='ffmpeg required')


@pytest.fixture
def setup(tmp_path, monkeypatch):
    monkeypatch.setenv('MOVIECREW_PROJECTS_ROOT', str(tmp_path / 'db'))
    fake = FakeRenderClient()
    monkeypatch.setattr(portal, '_render_client', lambda: (fake, None))
    for name in ('film-a', 'film-b'):
        s = StudioSession(name, Stage.SHOT_DEFS, MovieCrew(MockLLMClient()).make('A keeper.'), str(tmp_path/name), MockImageProvider(), backend='mock')
        s.produce()
        projects.save(s)
        portal._sessions[name] = s
    flow.init()
    yield TestClient(portal.app), fake, portal._sessions['film-a'], tmp_path
    portal._sessions.pop('film-a', None)
    portal._sessions.pop('film-b', None)


# ---- helpers -------------------------------------------------------------------

def video(project='film-a', duration_s=2.0, **extra):
    """A finished video item; no file, which is all the API needs to know."""
    item = {'id': str(uuid.uuid4()), 'project': project, 'kind': 'video', 'status': 'complete',
            'duration_s': duration_s, 'width': 64, 'height': 64, **extra}
    flow.put(item)
    return item['id']


def clip(clip_id, media_id, source_in, source_out):
    return {'id': clip_id, 'takes': [{'media_id': media_id, 'source_in': source_in, 'source_out': source_out}],
            'active': 0, 'mute': False, 'gain_db': 0.0}


def insert(index, clip_id, media_id, source_in, source_out):
    return {'op': 'insert_clip', 'index': index, 'clip': clip(clip_id, media_id, source_in, source_out)}


def lane_with_clip(media_id, kind='music'):
    return [{'op': 'add_lane', 'lane': {'id': 'music', 'kind': kind, 'name': 'Music', 'clips': []}},
            {'op': 'add_lane_clip', 'lane_id': 'music',
             'clip': {'id': 'm1', 'media_id': media_id, 'source_in': 0, 'source_out': 24, 'anchor_id': None,
                      'offset': 0, 'gain_db': 0.0, 'fade_in': 0, 'fade_out': 0, 'mute': False}}]


def post(client, base, commands, project='film-a', **extra):
    return client.post(f'/api/projects/{project}/sequence/commands',
                       json={'base_revision': base, 'commands': commands, **extra})


def stored_revisions(project='film-a'):
    with sequences.read_connection() as conn:
        return [r[0] for r in conn.execute('SELECT revision FROM film_sequences WHERE project=? ORDER BY revision', (project,))]


def write_legacy_row(project, payload):
    with flow.db() as conn:
        conn.execute('INSERT INTO film_cuts VALUES (?,?) ON CONFLICT(project) DO UPDATE SET payload=excluded.payload',
                     (project, json.dumps(payload)))


def legacy_row(project):
    with flow.db() as conn:
        row = conn.execute('SELECT payload FROM film_cuts WHERE project=?', (project,)).fetchone()
    return json.loads(row[0]) if row else None


def sequence_at(rate, primary):
    return Sequence.from_dict({'version': 2, 'rate': {'num': rate[0], 'den': rate[1]},
                               'canvas': {'aspect_ratio': '1:1', 'fit': 'contain', 'resolution': '480p'},
                               'primary': primary, 'lanes': []})


# ---- reading ---------------------------------------------------------------------

def test_a_film_with_no_edit_reads_as_revision_zero_and_nothing_is_stored(setup):
    client, *_ = setup
    response = client.get('/api/projects/film-a/sequence')
    assert response.status_code == 200
    assert response.json() == {'revision': 0, 'sequence': Sequence().to_dict(), 'media': {}}
    assert stored_revisions() == []
    assert client.get('/api/projects/film-a/sequence/revisions').json() == []


def test_a_legacy_cut_is_migrated_once_and_reads_back_the_same_every_time(setup):
    client, *_ = setup
    media = video()
    # Saved before clip ids existed.
    legacy = {'clips': [{'video_id': media, 'start': 0.25, 'end': 1.5, 'mute': True}], 'aspect_ratio': '9:16'}
    write_legacy_row('film-a', legacy)
    first = client.get('/api/projects/film-a/sequence').json()
    second = client.get('/api/projects/film-a/sequence').json()
    assert first == second and first['revision'] == 1
    row = legacy_row('film-a')
    clip_id = row['clips'][0].pop('id')
    assert row == legacy  # only given the id the old editor would have given it
    assert first['sequence']['primary'] == [{'id': clip_id, 'takes': [{'media_id': media, 'source_in': 6, 'source_out': 36}],
                                             'active': 0, 'mute': True, 'gain_db': 0.0,
                                             'scene': '', 'transition': 'cut', 'transition_frames': 0, 'story_shot': ''}]
    assert first['sequence']['rate'] == {'num': 24, 'den': 1} and first['sequence']['canvas']['aspect_ratio'] == '9:16'
    assert first['media'][media] == {'kind': 'video', 'duration_s': 2.0, 'frames': 48, 'width': 64, 'height': 64}
    assert stored_revisions() == [1]
    assert [r['origin'] for r in client.get('/api/projects/film-a/sequence/revisions').json()] == ['migration']
    # The old editor still reads back what it wrote, ids and all.
    assert client.get('/api/projects/film-a/cut').json()['clips'][0]['id'] == clip_id


# ---- commands --------------------------------------------------------------------

def test_commands_append_one_revision_and_return_the_sequence_with_its_media(setup):
    client, *_ = setup
    a, b = video(has_audio=True), video(duration_s=1.0)
    response = post(client, 0, [insert(0, 'c1', a, 0, 48), insert(1, 'c2', b, 0, 24),
                                {'op': 'trim_clip', 'clip_id': 'c1', 'source_in': 12, 'source_out': 36}],
                    label='Rough cut')
    assert response.status_code == 200, response.text
    body = response.json()
    assert body['revision'] == 1
    sequence = Sequence.from_dict(body['sequence'])
    assert [c.id for c in sequence.primary] == ['c1', 'c2'] and duration(sequence) == 48
    assert body['media'] == {a: {'kind': 'video', 'duration_s': 2.0, 'frames': 48, 'width': 64, 'height': 64, 'has_audio': True},
                             b: {'kind': 'video', 'duration_s': 1.0, 'frames': 24, 'width': 64, 'height': 64}}
    assert client.get('/api/projects/film-a/sequence').json() == body
    assert client.get('/api/projects/film-a/sequence/revisions').json()[0]['label'] == 'Rough cut'


def test_a_stale_base_revision_is_a_conflict_that_carries_the_latest_sequence(setup):
    client, *_ = setup
    a = video()
    first = post(client, 0, [insert(0, 'c1', a, 0, 48)])
    second = post(client, 0, [insert(0, 'c2', a, 0, 24)])
    assert first.status_code == 200 and second.status_code == 409
    body = second.json()
    assert body['revision'] == 1 and body['sequence'] == first.json()['sequence'] and 'revision 1' in body['detail']
    assert stored_revisions() == [1]


def test_a_retried_request_returns_the_first_result_and_applies_nothing_twice(setup):
    client, *_ = setup
    a = video()
    request = dict(request_id='req-1', label='Add')
    first = post(client, 0, [insert(0, 'c1', a, 0, 48)], **request)
    assert post(client, 1, [{'op': 'trim_clip', 'clip_id': 'c1', 'source_in': 0, 'source_out': 24}]).status_code == 200
    # The response to the first request was lost; the client sends it again,
    # with what is now a stale base revision.
    retry = post(client, 0, [insert(0, 'c1', a, 0, 48)], **request)
    assert retry.status_code == 200 and retry.json() == first.json()
    assert stored_revisions() == [1, 2]
    # The same request_id for a different change is a client bug, not a retry.
    reused = post(client, 2, [insert(0, 'c9', a, 0, 48)], request_id='req-1')
    assert reused.status_code == 422 and stored_revisions() == [1, 2]
    # Idempotency is per film.
    b = video('film-b')
    assert post(client, 0, [insert(0, 'c1', b, 0, 48)], project='film-b', request_id='req-1').json()['revision'] == 1


def test_a_bad_command_refuses_the_whole_request_and_stores_nothing(setup):
    client, *_ = setup
    a = video()
    empty = post(client, 0, [])
    assert empty.status_code == 400 and 'at least one command' in empty.json()['detail']
    unknown = post(client, 0, [{'op': 'explode'}])
    assert unknown.status_code == 400 and 'unknown op' in unknown.json()['detail']
    # The first command is fine; the second fails, so neither is kept.
    partial = post(client, 0, [insert(0, 'c1', a, 0, 48), {'op': 'remove_clip', 'clip_id': 'missing'}])
    assert partial.status_code == 400 and partial.json()['detail'].startswith('Command 2 of 2:')
    too_long = post(client, 0, [insert(0, 'c1', a, 0, 72)])
    assert too_long.status_code == 400 and 'only 2.000s long' in too_long.json()['detail']
    assert stored_revisions() == []


def test_media_must_be_a_finished_video_of_this_film(setup):
    client, *_ = setup
    foreign = video('film-b')
    queued = video(status='queued')
    for media_id, message in ((foreign, 'is not a video or sound file in this film'),
                              ('nope', 'is not a video or sound file in this film'),
                              (queued, 'is not a finished video')):
        response = post(client, 0, [insert(0, 'c1', media_id, 0, 12)])
        assert response.status_code == 400 and message in response.json()['detail']
    assert stored_revisions() == []


def test_request_and_result_bounds_are_enforced(setup, monkeypatch):
    client, *_ = setup
    a = video()
    many = post(client, 0, [insert(0, f'c{i}', a, 0, 1) for i in range(sequences.MAX_COMMANDS + 1)])
    assert many.status_code == 400 and f'at most {sequences.MAX_COMMANDS} commands' in many.json()['detail']
    assert post(client, 0, [insert(0, 'c1', a, 0, 1)], request_id='x' * (sequences.MAX_REQUEST_ID + 1)).status_code == 422
    assert post(client, 0, [insert(0, 'c1', a, 0, 1)], label='x' * (sequences.MAX_LABEL + 1)).status_code == 422
    monkeypatch.setattr(sequences, 'MAX_PRIMARY_CLIPS', 2)
    clips = post(client, 0, [insert(0, f'c{i}', a, 0, 1) for i in range(3)])
    assert clips.status_code == 400 and 'at most 2 clips' in clips.json()['detail']
    monkeypatch.setattr(sequences, 'MAX_TAKES_PER_CLIP', 1)
    takes = post(client, 0, [insert(0, 'c1', a, 0, 1),
                             {'op': 'add_take', 'clip_id': 'c1', 'take': {'media_id': a, 'source_in': 0, 'source_out': 2}}])
    assert takes.status_code == 400 and 'at most 1 takes' in takes.json()['detail']
    monkeypatch.setattr(sequences, 'MAX_LANES', 0)
    lanes = post(client, 0, lane_with_clip(a)[:1])
    assert lanes.status_code == 400 and 'at most 0 lanes' in lanes.json()['detail']
    monkeypatch.setattr(sequences, 'MAX_LANES', 1)
    monkeypatch.setattr(sequences, 'MAX_LANE_CLIPS', 0)
    lane_clips = post(client, 0, lane_with_clip(a))
    assert lane_clips.status_code == 400 and 'at most 0 clips in lanes' in lane_clips.json()['detail']
    assert stored_revisions() == []


@pytest.mark.parametrize('rate, allowed', [((1, 1), True), ((120, 1), True), ((30000, 1001), True),
                                           ((1, 2), False), ((121, 1), False), ((240000, 1001), False)])
def test_a_frame_rate_outside_1_to_120_fps_is_refused(setup, rate, allowed):
    client, *_ = setup
    a = video(duration_s=10.0)
    assert (sequences.bound_problems(sequence_at(rate, [clip('c1', a, 0, 1)])) == []) == allowed
    # No command sets the rate, so a film at another rate can only come from
    # storage; a change to it is still refused.
    sequences.commit('film-a', 0, sequence_at(rate, [clip('c1', a, 0, 1)]), 'commands')
    response = post(client, 1, [{'op': 'set_clip_mute', 'clip_id': 'c1', 'mute': True}])
    if allowed:
        assert response.status_code == 200, response.text
    else:
        assert response.status_code == 400 and 'between 1 and 120 fps' in response.json()['detail']
        assert stored_revisions() == [1]


def test_a_sequence_too_large_to_store_is_refused(setup, monkeypatch):
    client, *_ = setup
    a = video()
    huge_name = 'x' * sequences.MAX_SEQUENCE_BYTES
    huge = post(client, 0, [insert(0, 'c1', a, 0, 24),
                            {'op': 'add_lane', 'lane': {'id': 'l', 'kind': 'music', 'name': huge_name, 'clips': []}}])
    assert huge.status_code == 400 and f'more than the {sequences.MAX_SEQUENCE_BYTES}' in huge.json()['detail']
    assert stored_revisions() == []
    # The bound is on the JSON exactly as `append` stores it.
    small = sequence_at((24, 1), [clip('c1', a, 0, 24)])
    size = len(json.dumps(small.to_dict()))
    monkeypatch.setattr(sequences, 'MAX_SEQUENCE_BYTES', size)
    assert sequences.bound_problems(small) == []
    monkeypatch.setattr(sequences, 'MAX_SEQUENCE_BYTES', size - 1)
    assert sequences.bound_problems(small) == [
        f'This change makes the edit {size} bytes long, more than the {size - 1} a film can store; '
        'shorten long names or ids']


def test_each_film_sees_only_its_own_sequence(setup):
    client, *_ = setup
    a = video()
    assert post(client, 0, [insert(0, 'c1', a, 0, 48)]).status_code == 200
    assert client.get('/api/projects/film-b/sequence').json()['revision'] == 0
    assert client.get('/api/projects/film-b/sequence/revisions').json() == []
    assert client.get('/api/projects/film-b/sequence/revisions/1').status_code == 404
    assert client.post('/api/projects/film-b/sequence/restore', json={'base_revision': 0, 'revision': 1}).status_code == 404
    assert stored_revisions('film-b') == []
    for method, path, body in (('get', '/sequence', None), ('post', '/sequence/commands', {'base_revision': 0, 'commands': [insert(0, 'c1', a, 0, 1)]}),
                               ('get', '/sequence/revisions', None), ('get', '/sequence/revisions/1', None),
                               ('post', '/sequence/restore', {'base_revision': 1, 'revision': 1})):
        response = getattr(client, method)('/api/projects/no-such-film' + path, **({'json': body} if body else {}))
        assert response.status_code == 404 and response.json()['detail'] == 'Film not found'


# ---- history ---------------------------------------------------------------------

def test_revisions_are_listed_newest_first_without_snapshots(setup):
    client, *_ = setup
    a = video()
    post(client, 0, [insert(0, 'c1', a, 0, 48)], label='first')
    post(client, 1, [{'op': 'trim_clip', 'clip_id': 'c1', 'source_in': 0, 'source_out': 24},
                     {'op': 'set_clip_mute', 'clip_id': 'c1', 'mute': True}])
    post(client, 2, [{'op': 'remove_clip', 'clip_id': 'c1'}])
    listed = client.get('/api/projects/film-a/sequence/revisions').json()
    assert [(r['revision'], r['origin'], r['label'], r['ops']) for r in listed] == [
        (3, 'commands', None, ['remove_clip']), (2, 'commands', None, ['trim_clip', 'set_clip_mute']),
        (1, 'commands', 'first', ['insert_clip'])]
    assert all(set(r) == {'revision', 'created', 'origin', 'label', 'ops'} for r in listed)
    assert listed[0]['created'] >= listed[2]['created']
    page = client.get('/api/projects/film-a/sequence/revisions?limit=1&before=3').json()
    assert [r['revision'] for r in page] == [2]
    assert client.get('/api/projects/film-a/sequence/revisions?limit=0').status_code == 422


def test_one_revision_reads_back_whole_and_an_unknown_one_is_404(setup):
    client, *_ = setup
    a = video()
    first = post(client, 0, [insert(0, 'c1', a, 0, 48)], label='first').json()
    post(client, 1, [{'op': 'remove_clip', 'clip_id': 'c1'}])
    body = client.get('/api/projects/film-a/sequence/revisions/1').json()
    assert body['sequence'] == first['sequence'] and (body['revision'], body['origin'], body['label']) == (1, 'commands', 'first')
    assert isinstance(body['created'], float)
    assert client.get('/api/projects/film-a/sequence/revisions/3').status_code == 404


def test_restore_appends_a_new_revision_equal_to_an_earlier_one(setup):
    client, *_ = setup
    a = video()
    first = post(client, 0, [insert(0, 'c1', a, 0, 48)]).json()
    post(client, 1, [{'op': 'remove_clip', 'clip_id': 'c1'}])
    restored = client.post('/api/projects/film-a/sequence/restore', json={'base_revision': 2, 'revision': 1, 'request_id': 'undo-1'})
    assert restored.status_code == 200
    assert restored.json() == {**first, 'revision': 3}
    assert client.get('/api/projects/film-a/sequence/revisions?limit=1').json()[0]['ops'] == ['restore']
    assert client.get('/api/projects/film-a/sequence/revisions/3').json()['origin'] == 'restore'
    # Retried after a lost response: same answer, nothing new stored.
    again = client.post('/api/projects/film-a/sequence/restore', json={'base_revision': 2, 'revision': 1, 'request_id': 'undo-1'})
    assert again.status_code == 200 and again.json() == restored.json() and stored_revisions() == [1, 2, 3]
    stale = client.post('/api/projects/film-a/sequence/restore', json={'base_revision': 2, 'revision': 2})
    assert stale.status_code == 409 and stale.json()['revision'] == 3
    missing = client.post('/api/projects/film-a/sequence/restore', json={'base_revision': 3, 'revision': 9})
    assert missing.status_code == 404 and stored_revisions() == [1, 2, 3]


def test_only_the_newest_revisions_are_kept(setup, monkeypatch):
    client, *_ = setup
    monkeypatch.setattr(sequences, 'MAX_REVISIONS', 3)
    a = video()
    for base in range(5):
        assert post(client, base, [insert(0, f'c{base}', a, 0, 1)]).status_code == 200
    assert stored_revisions() == [3, 4, 5]
    assert [r['revision'] for r in client.get('/api/projects/film-a/sequence/revisions').json()] == [5, 4, 3]
    assert client.get('/api/projects/film-a/sequence/revisions/2').status_code == 404
    assert client.post('/api/projects/film-a/sequence/restore', json={'base_revision': 5, 'revision': 1}).status_code == 404
    assert post(client, 5, [insert(0, 'c5', a, 0, 1)]).json()['revision'] == 6
    assert stored_revisions() == [4, 5, 6]


# ---- concurrency -----------------------------------------------------------------

def test_two_writers_on_the_same_base_get_one_success_and_one_conflict(setup):
    a, b = sequence_at((24, 1), [clip('a', 'm', 0, 1)]), sequence_at((24, 1), [clip('b', 'm', 0, 1)])
    stored, replayed = sequences.commit('film-a', 0, a, 'commands')
    assert (stored.revision, replayed) == (1, False)
    with pytest.raises(sequences.Conflict) as lost:
        sequences.commit('film-a', 0, b, 'commands')
    assert lost.value.latest.revision == 1 and lost.value.latest.sequence == a
    assert sequences.latest('film-a').sequence == a


def test_two_threads_writing_on_the_same_base_get_one_success_and_one_conflict(setup):
    barrier, outcomes = threading.Barrier(2), []

    def write(name):
        barrier.wait()
        try:
            outcomes.append(sequences.commit('film-a', 0, sequence_at((24, 1), [clip(name, 'm', 0, 1)]), 'commands')[0].revision)
        except sequences.Conflict as exc:
            outcomes.append(('conflict', exc.latest.revision))
    threads = [threading.Thread(target=write, args=(name,)) for name in ('a', 'b')]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert sorted(outcomes, key=str) == [('conflict', 1), 1]
    assert stored_revisions() == [1]


def test_the_primary_key_turns_a_lost_race_into_a_conflict_not_an_overwrite(setup, monkeypatch):
    first = sequence_at((24, 1), [clip('a', 'm', 0, 1)])
    sequences.commit('film-a', 0, first, 'commands')
    # A writer that wrongly believes revision 0 is still the latest.
    monkeypatch.setattr(sequences, '_latest_revision', lambda conn, project: 0)
    with pytest.raises(sequences.Conflict):
        sequences.commit('film-a', 0, sequence_at((24, 1), [clip('b', 'm', 0, 1)]), 'commands')
    assert stored_revisions() == [1] and sequences.latest('film-a').sequence == first


# ---- the legacy /cut bridge ------------------------------------------------------

def test_a_legacy_save_appends_a_revision_and_reads_back_verbatim(setup):
    client, *_ = setup
    a = video()
    cut = {'clips': [{'id': 'x1', 'video_id': a, 'start': 0.1, 'end': 1.27, 'mute': False}], 'aspect_ratio': '16:9'}
    saved = client.put('/api/projects/film-a/cut', json=cut).json()
    assert client.get('/api/projects/film-a/cut').json() == saved
    current = client.get('/api/projects/film-a/sequence').json()
    assert current['revision'] == 1 and current['sequence'] == from_legacy_cut(saved).to_dict()
    assert client.get('/api/projects/film-a/sequence/revisions').json()[0]['origin'] == 'legacy_save'
    # The same film saved again (here 1.27 s and 1.26 s are the same frame) adds no revision,
    # and the old editor still reads back exactly what it wrote.
    again = {**cut, 'clips': [{**cut['clips'][0], 'end': 1.26}]}
    assert client.put('/api/projects/film-a/cut', json=again).status_code == 200
    assert stored_revisions() == [1]
    assert client.get('/api/projects/film-a/cut').json()['clips'][0]['end'] == 1.26
    assert client.put('/api/projects/film-a/cut', json={**cut, 'aspect_ratio': '1:1'}).status_code == 200
    assert stored_revisions() == [1, 2]


def test_after_a_new_editor_change_the_legacy_read_is_the_latest_sequence(setup):
    client, *_ = setup
    a = video()
    client.put('/api/projects/film-a/cut', json={'clips': [{'id': 'x1', 'video_id': a, 'start': 0, 'end': 1.5}]})
    changed = post(client, 1, [{'op': 'trim_clip', 'clip_id': 'x1', 'source_in': 6, 'source_out': 18}]).json()
    assert client.get('/api/projects/film-a/cut').json() == to_legacy_cut(Sequence.from_dict(changed['sequence']))
    assert legacy_row('film-a')['clips'][0]['end'] == 1.5  # the row itself is not rewritten
    # A legacy save of a representable film continues the same history.
    cut = {'clips': [{'id': 'x1', 'video_id': a, 'start': 0.5, 'end': 1.0, 'mute': False}], 'aspect_ratio': '16:9'}
    assert client.put('/api/projects/film-a/cut', json=cut).status_code == 200
    assert stored_revisions() == [1, 2, 3]
    assert client.get('/api/projects/film-a/cut').json() == cut


@pytest.mark.parametrize('change', ['lane', 'take', 'gain', 'rate'])
def test_a_legacy_save_that_would_discard_new_editor_work_is_refused(setup, change):
    client, *_ = setup
    a = video()
    cut = {'clips': [{'id': 'x1', 'video_id': a, 'start': 0, 'end': 1.0, 'mute': False}], 'aspect_ratio': '16:9'}
    client.put('/api/projects/film-a/cut', json=cut)
    if change == 'rate':
        sequences.commit('film-a', 1, sequence_at((25, 1), [clip('x1', a, 0, 25)]), 'commands')
    else:
        commands = {'lane': lane_with_clip(a),
                    'take': [{'op': 'add_take', 'clip_id': 'x1', 'take': {'media_id': a, 'source_in': 0, 'source_out': 12}}],
                    'gain': [{'op': 'set_clip_gain', 'clip_id': 'x1', 'gain_db': -6.0}]}[change]
        assert post(client, 1, commands).status_code == 200
    before = client.get('/api/projects/film-a/sequence').json()
    refused = client.put('/api/projects/film-a/cut', json={**cut, 'aspect_ratio': '1:1'})
    assert refused.status_code == 409 and 'Reload the page' in refused.json()['detail']
    assert client.get('/api/projects/film-a/sequence').json() == before
    assert legacy_row('film-a') == cut


def test_a_legacy_save_with_two_clips_sharing_an_id_is_refused(setup):
    client, *_ = setup
    a = video()
    dup = {'id': 'same', 'video_id': a, 'start': 0, 'end': 1.0}
    response = client.put('/api/projects/film-a/cut', json={'clips': [dup, dup]})
    assert response.status_code == 400 and 'same' in response.json()['detail']
    assert legacy_row('film-a') is None and stored_revisions() == []


# ---- export ----------------------------------------------------------------------

def test_export_snapshots_the_latest_sequence_and_migrates_a_legacy_cut(setup, monkeypatch):
    client, *_ = setup
    monkeypatch.setattr(flow, 'launch', lambda *args: None)
    a = video()
    write_legacy_row('film-a', {'clips': [{'id': 'x1', 'video_id': a, 'start': 0, 'end': 1.0}], 'aspect_ratio': '1:1'})
    export = client.post('/api/projects/film-a/exports')
    assert export.status_code == 200, export.text
    item = flow.get('film-a', export.json()['id'])
    sequence = Sequence.from_dict(item['sequence'])
    assert item['sequence_revision'] == 1 and stored_revisions() == [1]
    assert [c.take.source_out for c in sequence.primary] == [24]
    assert item['cut'] == to_legacy_cut(sequence)


def test_export_refuses_an_empty_film_and_missing_media_but_takes_video_lanes(setup, monkeypatch):
    client, *_ = setup
    monkeypatch.setattr(flow, 'launch', lambda *args: None)
    a = video()
    empty = client.post('/api/projects/film-a/exports')
    assert empty.status_code == 400 and 'at least one clip' in empty.json()['detail']
    post(client, 0, [insert(0, 'c1', a, 0, 24), *lane_with_clip(a, kind='video')])
    # A video lane is an AI edit layer: composited over the shot, not refused.
    assert client.post('/api/projects/film-a/exports').status_code == 200
    post(client, 1, [{'op': 'remove_lane_clip', 'lane_clip_id': 'm1'}])
    assert client.post('/api/projects/film-a/exports').status_code == 200  # an empty lane renders nothing
    gone = video(status='failed')
    sequences.commit('film-a', 2, sequence_at((24, 1), [clip('c1', gone, 0, 1)]), 'commands')
    missing = client.post('/api/projects/film-a/exports')
    assert missing.status_code == 400 and 'not a finished video' in missing.json()['detail']
    assert client.post('/api/projects/no-such-film/exports').status_code == 404


# ---- frame-exact export (real ffmpeg) ---------------------------------------------

def ffmpeg(*args):
    subprocess.run(['ffmpeg', '-nostdin', '-loglevel', 'error', '-y', *args], check=True)


def make_source(path, rate, frames, base, tone):
    """Frame n of the source has luma base+2n, so every frame names itself."""
    args = ['-f', 'lavfi', '-i', f'color=c=black:s=64x64:r={rate},format=yuv420p,geq=lum={base}+2*N:cb=128:cr=128']
    if tone:
        args += ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-c:a', 'aac', '-shortest']
    ffmpeg(*args, '-frames:v', str(frames), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '0',
           '-pix_fmt', 'yuv420p', str(path))


@pytest.fixture(scope='module')
def sources(tmp_path_factory):
    d = tmp_path_factory.mktemp('sequence-sources')
    make_source(d/'a24.mp4', '24', 48, 16, tone=True)
    make_source(d/'b24.mp4', '24', 48, 120, tone=False)
    make_source(d/'c30.mp4', '30', 60, 16, tone=False)  # resampled to 24 fps by the export
    make_source(d/'a_ntsc.mp4', '30000/1001', 60, 16, tone=True)
    make_source(d/'b_ntsc.mp4', '30000/1001', 45, 120, tone=False)
    return d


def add_source(tmp, path, frames, rate, has_audio):
    copy = tmp/f'{uuid.uuid4()}.mp4'
    shutil.copy(path, copy)
    return video(duration_s=frames * rate[1] / rate[0], path=str(copy), has_audio=has_audio)


def center_luma(path):
    """Mean luma of the centre 4x4 pixels of every frame, read raw (no range conversion)."""
    raw = subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', str(path), '-vf', 'crop=4:4:(iw-4)/2:(ih-4)/2',
                          '-pix_fmt', 'yuv420p', '-f', 'rawvideo', '-'], capture_output=True, check=True).stdout
    size = 16 + 4 + 4
    return [sum(raw[i:i + 16]) / 16 for i in range(0, len(raw), size)]


def stream_info(path):
    out = subprocess.run(['ffprobe', '-v', 'error', '-count_frames', '-show_streams', '-of', 'json', str(path)],
                         capture_output=True, text=True, check=True).stdout
    return {s['codec_type']: s for s in json.loads(out)['streams']}


def mono_samples(path):
    raw = subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', str(path), '-vn', '-ac', '1', '-ar', '48000',
                          '-f', 'f32le', '-'], capture_output=True, check=True).stdout
    return array('f', raw)


def rms(samples, start, end):
    window = samples[start:end]
    return (sum(s * s for s in window) / len(window)) ** 0.5


def export(client, project='film-a'):
    response = client.post(f'/api/projects/{project}/exports')
    assert response.status_code == 200, response.text
    flow.work(project, response.json()['id'])
    item = flow.get(project, response.json()['id'])
    assert item['status'] == 'complete', item.get('error')
    return item


def check_timing(path, sequence):
    info = stream_info(path)
    v, a = info['video'], info['audio']
    rate = f'{sequence.rate.num}/{sequence.rate.den}'
    assert int(v['nb_read_frames']) == duration(sequence)
    assert v['r_frame_rate'] == v['avg_frame_rate'] == rate
    assert abs(float(a['duration']) - float(v['duration'])) <= 1024 / 48000
    assert (a['sample_rate'], a['channels']) == ('48000', 2)


@needs_ffmpeg
def test_export_shows_exactly_the_frames_of_the_sequence_at_24_fps(setup, sources, monkeypatch):
    client, _, _, tmp = setup
    monkeypatch.setattr(flow, 'launch', lambda *args: None)
    a = add_source(tmp, sources/'a24.mp4', 48, (24, 1), True)
    b = add_source(tmp, sources/'b24.mp4', 48, (24, 1), False)
    c = add_source(tmp, sources/'c30.mp4', 60, (30, 1), False)
    built = post(client, 0, [insert(0, 'c1', a, 0, 48), insert(1, 'c2', b, 0, 48), insert(2, 'c3', c, 0, 48),
                             insert(3, 'c4', a, 0, 48),
                             {'op': 'set_canvas', 'aspect_ratio': '1:1', 'fit': 'contain', 'resolution': '480p'}])
    assert built.status_code == 200, built.text
    edited = post(client, 1, [
        {'op': 'trim_clip', 'clip_id': 'c1', 'source_in': 5, 'source_out': 20},       # timeline 0-15
        {'op': 'split_clip', 'clip_id': 'c2', 'frame': 25, 'new_id': 'c2b'},          # b 0-10 at 15-25, b 10-48 after
        {'op': 'trim_clip', 'clip_id': 'c2b', 'source_in': 30, 'source_out': 49},     # 25-44; frame 48 is past b's end
        {'op': 'trim_clip', 'clip_id': 'c3', 'source_in': 7, 'source_out': 31},       # 44-68
        {'op': 'set_clip_mute', 'clip_id': 'c3', 'mute': True},
        {'op': 'trim_clip', 'clip_id': 'c4', 'source_in': 30, 'source_out': 42},      # 68-80
        {'op': 'set_clip_gain', 'clip_id': 'c4', 'gain_db': -20.0},
    ])
    assert edited.status_code == 200, edited.text
    sequence = Sequence.from_dict(edited.json()['sequence'])
    assert duration(sequence) == 80
    item = export(client)
    assert item['sequence_revision'] == 2
    check_timing(item['path'], sequence)

    # The 30 fps source must show what its 24 fps editing proxy shows.
    proxy_path = tmp/'c-proxy.mp4'
    proxy.build_proxy(sources/'c30.mp4', proxy_path, 24, 1)
    proxy_luma = center_luma(proxy_path)
    expected = ([16 + 2 * (5 + j) for j in range(15)]
                + [120 + 2 * j for j in range(10)]
                + [120 + 2 * min(30 + j, 47) for j in range(19)]   # the last frame is held
                + [proxy_luma[7 + j] for j in range(24)]
                + [16 + 2 * (30 + j) for j in range(12)])
    luma = center_luma(item['path'])
    assert len(luma) == len(expected) == 80
    for frame, (got, want) in enumerate(zip(luma, expected)):
        assert abs(got - want) <= 1, (frame, got, want)
    # The first and last frame of every clip, spelled out: where off-by-ones live.
    for frame, want in [(0, 26), (14, 54), (15, 120), (24, 138), (25, 180), (42, 214), (43, 214),
                        (68, 76), (79, 98)]:
        assert abs(luma[frame] - want) <= 1, (frame, luma[frame], want)
    assert abs(luma[44] - proxy_luma[7]) <= 1 and abs(luma[67] - proxy_luma[30]) <= 1

    # Sound: the tone where c1 plays, silence for the silent source and the
    # muted clip, the tone 20 dB down for c4. 2000 samples per frame.
    samples = mono_samples(item['path'])
    loud = rms(samples, 2 * 2000, 13 * 2000)
    assert loud > 0.05
    assert rms(samples, 17 * 2000, 42 * 2000) < 1e-3
    assert rms(samples, 46 * 2000, 66 * 2000) < 1e-3
    assert 0.08 < rms(samples, 70 * 2000, 78 * 2000) / loud < 0.125


@needs_ffmpeg
def test_export_is_frame_exact_at_30000_1001(setup, sources, monkeypatch):
    client, _, _, tmp = setup
    monkeypatch.setattr(flow, 'launch', lambda *args: None)
    rate = (30000, 1001)
    a = add_source(tmp, sources/'a_ntsc.mp4', 60, rate, True)
    b = add_source(tmp, sources/'b_ntsc.mp4', 45, rate, False)
    # No command changes the frame rate, so the film starts in storage.
    sequences.commit('film-a', 0, sequence_at(rate, [clip('c1', a, 3, 40), clip('c2', b, 10, 46)]), 'commands')
    edited = post(client, 1, [{'op': 'split_clip', 'clip_id': 'c1', 'frame': 20, 'new_id': 'c1b'}])
    assert edited.status_code == 200, edited.text
    sequence = Sequence.from_dict(edited.json()['sequence'])
    assert duration(sequence) == 73
    item = export(client)
    check_timing(item['path'], sequence)
    expected = ([16 + 2 * (3 + j) for j in range(37)]
                + [120 + 2 * min(10 + j, 44) for j in range(36)])
    luma = center_luma(item['path'])
    assert len(luma) == 73
    for frame, (got, want) in enumerate(zip(luma, expected)):
        assert abs(got - want) <= 1, (frame, got, want)
    for frame, want in [(0, 22), (19, 60), (20, 62), (36, 94), (37, 140), (71, 208), (72, 208)]:
        assert abs(luma[frame] - want) <= 1, (frame, luma[frame], want)


@needs_ffmpeg
def test_an_export_item_from_before_sequences_still_renders(setup, sources):
    client, _, _, tmp = setup
    a = add_source(tmp, sources/'a24.mp4', 48, (24, 1), True)
    item = {'id': str(uuid.uuid4()), 'project': 'film-a', 'kind': 'export', 'status': 'queued', 'created': 0,
            'cut': {'clips': [{'id': 'x1', 'video_id': a, 'start': 0, 'end': 0.5, 'mute': False}],
                    'aspect_ratio': '1:1', 'fit': 'contain', 'resolution': '480p'}}
    flow.put(item)
    flow.work('film-a', item['id'])
    done = flow.get('film-a', item['id'])
    assert done['status'] == 'complete', done.get('error')
    assert 0.45 < flow.probe(done['path'])[0] < 0.6


@needs_ffmpeg
def test_export_dissolves_and_fades_without_changing_any_clip_length(setup, sources, monkeypatch):
    client, _, _, tmp = setup
    monkeypatch.setattr(flow, 'launch', lambda *args: None)
    a = add_source(tmp, sources/'a24.mp4', 48, (24, 1), True)
    b = add_source(tmp, sources/'b24.mp4', 48, (24, 1), False)
    built = post(client, 0, [insert(0, 'c1', a, 0, 24), insert(1, 'c2', b, 0, 24), insert(2, 'c3', a, 0, 24),
                             {'op': 'set_clip_transition', 'clip_id': 'c2', 'transition': 'dissolve', 'frames': 8},
                             {'op': 'set_clip_transition', 'clip_id': 'c3', 'transition': 'fade', 'frames': 6}])
    assert built.status_code == 200, built.text
    sequence = Sequence.from_dict(built.json()['sequence'])
    assert duration(sequence) == 72
    item = export(client)
    check_timing(item['path'], sequence)
    luma = center_luma(item['path'])
    # c1 untouched; c2's head dissolves from a's frames after c1's cut (a[24] = 64) into b.
    assert abs(luma[23] - (16 + 2 * 23)) <= 1
    assert abs(luma[24] - 64) <= 6
    assert 70 < luma[28] < 130
    assert abs(luma[32] - (120 + 2 * 8)) <= 1
    # The fade: c2's tail goes to black, c3 comes up from it, then plays as it is.
    assert abs(luma[41] - (120 + 2 * 17)) <= 1
    assert luma[47] < 20 and luma[48] < 20
    assert abs(luma[54] - (16 + 2 * 6)) <= 1
    # c3's sound fades up from silence.
    samples = mono_samples(item['path'])
    assert rms(samples, 48 * 2000, 49 * 2000) < rms(samples, 60 * 2000, 70 * 2000) / 3
