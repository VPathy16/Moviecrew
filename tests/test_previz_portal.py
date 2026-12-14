"""Tests for previz clips as film media items.

Blender is replaced by a fake that writes a small real MP4 with ffmpeg, so
everything downstream (probe, listing, serving, sequences, proxies) runs for
real. One test at the end uses the real Blender, and is skipped without it.
"""
import math
import importlib
import json
import shutil
import subprocess
import uuid

import pytest
from fastapi.testclient import TestClient
from moviecrew import projects
from moviecrew.angles import angle_ids, catalogue, get_angle
from moviecrew.crew import MovieCrew
from moviecrew.mock import MockLLMClient
from moviecrew.image import MockImageProvider
from moviecrew.previz import PrevizError, find_blender
from moviecrew.studio import StudioSession, Stage
from moviecrew.render import FakeRenderClient
from moviecrew.portal import film_workflow as flow
from moviecrew.portal import previz as pv
from moviecrew.portal import proxy

portal = importlib.import_module('moviecrew.portal.app')

pytestmark = pytest.mark.skipif(not shutil.which('ffmpeg') or not shutil.which('ffprobe'), reason='ffmpeg required')


class FakeBlender:
    """Stands in for render_previz: a test-pattern MP4 of the blocking's length and the asked size."""

    def __init__(self, fail=None):
        self.fail = fail
        self.calls = []
        self.status_during_render = []

    def __call__(self, blocking, out_path, *, width, height, blender=None, timeout=None):
        self.calls.append(dict(blocking=blocking, width=width, height=height, blender=blender))
        item_id = out_path.stem
        self.status_during_render.append(flow.get(self.project, item_id)['status'])
        if self.fail:
            raise self.fail
        out_path.parent.mkdir(parents=True, exist_ok=True)
        seconds = blocking.frame_count / blocking.fps
        subprocess.run(['ffmpeg', '-nostdin', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i',
                        f'testsrc=size={width}x{height}:rate={blocking.fps}:duration={seconds}',
                        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', str(out_path)], check=True)
        return out_path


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
    blender = FakeBlender()
    blender.project = 'film-a'
    monkeypatch.setattr(pv, 'render_previz', blender)
    monkeypatch.setattr(pv, 'find_blender', lambda: '/fake/blender')
    # Renders run inline, so a POST is followed by a finished item.
    monkeypatch.setattr(pv, '_spawn', lambda target, *args: target(*args))
    pv._rendering.clear()
    yield TestClient(portal.app), blender, portal._sessions['film-a'], tmp_path
    pv._rendering.clear()
    portal._sessions.pop('film-a', None)
    portal._sessions.pop('film-b', None)


def body(**overrides):
    data = {'request_id': str(uuid.uuid4()), 'angle': 'three_quarter_right'}
    data.update(overrides)
    return data


def post(client, project='film-a', **overrides):
    return client.post(f'/api/projects/{project}/previz', json=body(**overrides))


def film_items(project='film-a'):
    return flow.items(project)


# ---- the catalogue -------------------------------------------------------------

def test_angles_route_serves_the_catalogue(setup):
    client, *_ = setup
    response = client.get('/api/angles')
    assert response.status_code == 200
    assert response.json() == {'angles': catalogue()}


# ---- creating a previz -----------------------------------------------------------

def test_a_previz_becomes_a_finished_video_item(setup):
    client, blender, _, _ = setup
    response = post(client, angle='profile_left', move='dolly_in', speed='slow', framing='wide',
                    lens_mm=35, duration_s=2, aspect_ratio='9:16')
    assert response.status_code == 200, response.text
    created = response.json()
    assert created['status'] == 'queued' and created['video_url'] is None
    item = client.get(f"/api/projects/film-a/previz/{created['id']}").json()
    assert item['status'] == 'complete', item.get('error')
    assert item['kind'] == 'video' and item['previz'] is True
    assert (item['backend'], item['model'], item['offline']) == ('previz', 'Blender previz', False)
    assert (item['width'], item['height']) == (480, 854)          # measured from the file
    assert item['duration_s'] == pytest.approx(2.0, abs=0.05)
    assert item['has_audio'] is False and item['error'] is None
    assert item['video_url'] == f"/api/projects/film-a/film-media/{created['id']}"
    assert 'path' not in item
    camera = item['camera']
    assert (camera['azimuth_deg'], camera['elevation_deg']) == (270.0, 0.0)
    assert (camera['move'], camera['speed'], camera['framing']) == ('dolly_in', 'slow', 'wide')
    assert (camera['distance_m'], camera['lens_mm'], camera['duration_s'], camera['fps']) == (9.0, 35.0, 2.0, 24)
    assert camera['angle'] == 'profile_left'
    # What reached the renderer is numbers, from the server's own blocking.
    call, = blender.calls
    assert (call['width'], call['height'], call['blender']) == (480, 854, '/fake/blender')
    assert call['blocking'].move == 'dolly_in' and call['blocking'].azimuth_deg == 270.0
    assert call['blocking'].frame_count == 48


def test_status_moves_queued_running_complete(setup, monkeypatch):
    client, blender, _, _ = setup
    spawned = []
    monkeypatch.setattr(pv, '_spawn', lambda target, *args: spawned.append((target, args)))
    item_id = post(client).json()['id']
    assert client.get(f'/api/projects/film-a/previz/{item_id}').json()['status'] == 'queued'
    target, args = spawned.pop()
    target(*args)
    assert blender.status_during_render == ['running']
    assert client.get(f'/api/projects/film-a/previz/{item_id}').json()['status'] == 'complete'


def test_explicit_numbers_instead_of_an_angle(setup):
    client, blender, _, _ = setup
    item = post(client, angle=None, azimuth_deg=200.5, elevation_deg=-10).json()
    assert item['camera']['azimuth_deg'] == 200.5 and item['camera']['elevation_deg'] == -10
    assert item['camera']['angle'] is None
    # Azimuth alone keeps the default camera height and records the angle it gives.
    level = post(client, angle=None, azimuth_deg=10).json()
    # (1.6 m camera, aiming at the chest 1.25 m up from 3 m away: looking down 6.65 degrees.)
    assert level['camera']['elevation_deg'] == pytest.approx(6.654, abs=1e-3)


def test_every_catalogue_angle_and_every_move_is_accepted(setup):
    client, blender, _, _ = setup
    for angle_id in angle_ids():
        assert post(client, angle=angle_id).status_code == 200
    for move in pv.MOVE_KINDS:
        assert post(client, move=move).status_code == 200
    assert {c['blocking'].azimuth_deg for c in blender.calls} >= {get_angle(a).azimuth_deg for a in angle_ids()}


def test_defaults(setup):
    client, *_ = setup
    item = post(client).json()
    camera = item['camera']
    assert (camera['move'], camera['speed'], camera['framing'], camera['lens_mm'], camera['duration_s']) == \
        ('static', 'normal', 'medium', 50.0, 3.0)
    assert (item['width'], item['height']) == (854, 480)


def test_shot_id_must_belong_to_this_film(setup):
    client, _, s, _ = setup
    shot_id = s.project.scenes[0].shots[0].id
    assert post(client, shot_id=shot_id).json()['shot_id'] == shot_id
    assert post(client, shot_id='no-such-shot').status_code == 404
    assert post(client).json()['shot_id'] is None


@pytest.mark.parametrize('overrides,fragment', [
    ({'request_id': 'not-a-uuid'}, 'request_id'),
    ({'request_id': None}, 'request_id'),
    ({'angle': 'dutch'}, 'three_quarter_right'),                     # lists the valid ids
    ({'angle': None}, 'Name an angle'),
    ({'angle': None, 'elevation_deg': 10}, 'Name an angle'),
    ({'azimuth_deg': 45}, 'not both'),
    ({'elevation_deg': 10}, 'not both'),
    ({'angle': None, 'azimuth_deg': 360}, 'azimuth_deg'),
    ({'angle': None, 'azimuth_deg': -1}, 'azimuth_deg'),
    ({'angle': None, 'azimuth_deg': '45'}, 'azimuth_deg'),           # strict: no strings for numbers
    ({'angle': None, 'azimuth_deg': True}, 'azimuth_deg'),
    ({'angle': None, 'azimuth_deg': 0, 'elevation_deg': 90.5}, 'elevation_deg'),
    ({'angle': None, 'azimuth_deg': 0, 'elevation_deg': -91}, 'elevation_deg'),
    ({'move': 'whip_pan'}, 'move'),
    ({'move': 'Dolly In'}, 'move'),
    ({'speed': 'medium'}, 'speed'),
    ({'framing': 'huge'}, 'framing'),
    ({'framing': 'medium; rm -rf /'}, 'framing'),
    ({'lens_mm': 7}, 'lens_mm'),
    ({'lens_mm': 301}, 'lens_mm'),
    ({'lens_mm': '50mm'}, 'lens_mm'),
    ({'duration_s': 0.5}, 'duration_s'),
    ({'duration_s': 15.5}, 'duration_s'),
    ({'aspect_ratio': '4:3'}, 'aspect_ratio'),
    ({'shot_id': ''}, 'shot_id'),
    ({'shot_id': 'x' * 201}, 'shot_id'),
    ({'prompt': 'extra field'}, 'prompt'),
    ({'angle': 7}, 'angle'),
])
def test_every_invalid_request_is_refused_and_creates_nothing(setup, overrides, fragment):
    client, blender, _, _ = setup
    data = body(**overrides)
    data = {k: v for k, v in data.items() if not (k == 'request_id' and v is None)}
    response = client.post('/api/projects/film-a/previz', json=data)
    assert response.status_code == 422, response.text
    assert fragment in response.text
    assert film_items() == [] and blender.calls == []


def test_non_finite_numbers_are_refused(setup):
    client, blender, _, _ = setup
    for value in ('NaN', 'Infinity'):
        raw = json.dumps(body(angle=None)).replace('}', f', "azimuth_deg": {value}}}')
        response = client.post('/api/projects/film-a/previz', content=raw, headers={'content-type': 'application/json'})
        assert response.status_code == 422 and 'not a JSON number' in response.text
    assert client.post('/api/projects/film-a/previz', content=b'{not json',
                       headers={'content-type': 'application/json'}).status_code == 422
    assert film_items() == [] and blender.calls == []


# ---- ownership and idempotency ----------------------------------------------------

def test_another_films_previz_is_not_found(setup):
    client, *_ = setup
    item_id = post(client).json()['id']
    assert client.get(f'/api/projects/film-b/previz/{item_id}').status_code == 404
    assert client.get(f'/api/projects/film-b/film-media/{item_id}').status_code == 404
    assert client.get(f'/api/projects/film-a/previz/{uuid.uuid4()}').status_code == 404
    assert client.get(f'/api/projects/no-such-film/previz/{item_id}').status_code == 404
    assert client.post('/api/projects/no-such-film/previz', json=body()).status_code == 404


def test_a_request_id_owned_by_another_film_is_refused(setup):
    client, blender, _, _ = setup
    request = body()
    assert client.post('/api/projects/film-a/previz', json=request).status_code == 200
    response = client.post('/api/projects/film-b/previz', json=request)
    assert response.status_code == 409
    assert film_items('film-b') == [] and len(blender.calls) == 1
    assert flow.get('film-a', request['request_id'])['project'] == 'film-a'


def test_the_previz_route_only_reads_previz_items(setup):
    client, *_ = setup
    other = {'id': str(uuid.uuid4()), 'project': 'film-a', 'kind': 'video', 'status': 'complete'}
    flow.put(other)
    assert client.get(f"/api/projects/film-a/previz/{other['id']}").status_code == 404
    # Nor can a previz request take over an existing video's id.
    assert post(client, request_id=other['id']).status_code == 409
    assert flow.get('film-a', other['id']) == other


def test_the_same_request_id_returns_the_same_item_and_renders_once(setup):
    client, blender, _, _ = setup
    request = body()
    first = client.post('/api/projects/film-a/previz', json=request).json()
    second = client.post('/api/projects/film-a/previz', json=request)
    assert second.status_code == 200
    assert second.json()['id'] == first['id'] and second.json()['status'] == 'complete'
    # Even with different settings: the id names the request, not its contents.
    third = client.post('/api/projects/film-a/previz', json={**request, 'angle': 'back'})
    assert third.json()['camera']['azimuth_deg'] == 45.0
    assert len(blender.calls) == 1 and len(film_items()) == 1


# ---- when Blender is missing or fails ---------------------------------------------

# ---- the animatic: every shot's written camera ----------------------------------------------


def test_the_animatic_renders_every_shot_from_its_written_camera(setup):
    client, blender, session, _ = setup
    shots = [shot for scene in session.project.scenes for shot in scene.shots]
    answer = client.post('/api/projects/film-a/animatic', json={})
    assert answer.status_code == 200, answer.text
    body = answer.json()
    assert [entry['shot_id'] for entry in body['shots']] == [shot.id for shot in shots]
    assert body['started'] == len(shots) == len(blender.calls)
    for entry, shot, made in zip(body['shots'], shots, blender.calls):
        assert made['blocking'].shot_id == shot.id
        assert made['blocking'].frame_count == round(min(15, shot.duration_s) * pv.FPS)
        assert entry['item']['previz'] is True and entry['item']['animatic']
        assert entry['item']['camera']['written'] == {'camera_move': shot.camera_move, 'lens': shot.lens, 'framing': shot.framing}
    # They are ordinary finished videos of their shots.
    listed = {item['id']: item for item in client.get('/api/projects/film-a/videos').json()['items']}
    for entry in body['shots']:
        assert listed[entry['item']['id']]['status'] == 'complete' and listed[entry['item']['id']]['video_url']


def test_the_animatic_aims_at_what_each_shot_size_frames(setup):
    """A close-up aimed at the top of the head cut the face off the bottom of the frame."""
    from types import SimpleNamespace
    from moviecrew.blocking import block_shot, look_at_rotation
    assert pv.aim_height('Close-up on her hands') == pv.aim_height('extreme close-up') == 1.57
    assert pv.aim_height('medium close-up, low angle') == 1.45
    assert pv.aim_height('wide, low angle') == 0.85
    assert pv.aim_height('') == pv.aim_height('something unreadable') == pv.AIM_HEIGHT_M['medium']
    assert set(pv.AIM_HEIGHT_M) == {phrase for phrase, _ in pv.FRAMING_DISTANCE_M}

    client, blender, session, _ = setup
    shot = session.project.scenes[0].shots[0]
    shot.framing, shot.camera_move = 'close-up', 'static'
    client.post('/api/projects/film-a/animatic', json={'shot_ids': [shot.id]})
    start = blender.calls[-1]['blocking'].keyframes[0]
    assert start.rotation_euler == look_at_rotation(start.location, (0.0, 0.0, 1.57))
    # The head (1.44 m to 1.70 m) sits inside the frame of a 50 mm lens at this distance, top and bottom.
    half_view = math.hypot(start.location[0], start.location[1]) * (36 / 16 * 9 / 2) / 50
    assert 1.57 - half_view < 1.44 and 1.70 < 1.57 + half_view
    old = block_shot(SimpleNamespace(id='x', duration_s=1, camera_move='static', lens='', framing='close-up')).keyframes[0]
    assert old.rotation_euler != start.rotation_euler


def test_asking_again_renders_only_shots_whose_camera_changed(setup):
    client, blender, session, _ = setup
    first = client.post('/api/projects/film-a/animatic', json={}).json()
    again = client.post('/api/projects/film-a/animatic', json={}).json()
    assert again['started'] == 0 and len(blender.calls) == first['started']
    assert [entry['item']['id'] for entry in again['shots']] == [entry['item']['id'] for entry in first['shots']]
    assert all(entry['item']['status'] == 'complete' for entry in again['shots'])

    shot = session.project.scenes[0].shots[0]
    shot.camera_move = 'slow orbit left'
    changed = client.post('/api/projects/film-a/animatic', json={}).json()
    assert changed['started'] == 1
    assert changed['shots'][0]['item']['id'] != first['shots'][0]['item']['id']
    assert [entry['item']['id'] for entry in changed['shots'][1:]] == [entry['item']['id'] for entry in first['shots'][1:]]


def test_the_animatic_can_cover_chosen_shots_and_refuses_unknown_ones(setup):
    client, blender, session, _ = setup
    shot = session.project.scenes[0].shots[-1]
    one = client.post('/api/projects/film-a/animatic', json={'shot_ids': [shot.id], 'aspect_ratio': '9:16'}).json()
    assert [entry['shot_id'] for entry in one['shots']] == [shot.id]
    assert (blender.calls[0]['width'], blender.calls[0]['height']) == pv.SIZES['9:16']
    assert client.post('/api/projects/film-a/animatic', json={'shot_ids': ['nope']}).status_code == 404
    assert client.post('/api/projects/film-a/animatic', json={'frames': 3}).status_code == 422
    assert client.post('/api/projects/no-such-film/animatic', json={}).status_code == 404


def test_the_animatic_needs_blender_and_a_failed_shot_is_retried(setup, monkeypatch):
    client, blender, _, _ = setup
    monkeypatch.setattr(pv, 'find_blender', lambda: None)
    refused = client.post('/api/projects/film-a/animatic', json={})
    assert refused.status_code == 503 and 'Blender' in refused.json()['detail']
    assert client.get('/api/projects/film-a/videos').json()['items'] == []

    monkeypatch.setattr(pv, 'find_blender', lambda: '/fake/blender')
    blender.fail = PrevizError('Blender could not render this previz.')
    failed = client.post('/api/projects/film-a/animatic', json={}).json()
    assert failed['started'] == len(failed['shots'])
    blender.fail = None
    retried = client.post('/api/projects/film-a/animatic', json={}).json()
    assert retried['started'] == len(retried['shots'])
    assert all(client.get(f"/api/projects/film-a/previz/{entry['item']['id']}").json()['status'] == 'complete' for entry in retried['shots'])


def test_no_blender_answers_503_and_creates_nothing(setup, monkeypatch):
    client, blender, _, _ = setup
    monkeypatch.setattr(pv, 'find_blender', lambda: None)
    response = post(client)
    assert response.status_code == 503
    assert 'Install Blender' in response.json()['detail'] and 'MOVIECREW_BLENDER' in response.json()['detail']
    assert film_items() == [] and blender.calls == []


def test_a_failed_render_is_recorded_and_a_new_request_retries(setup, monkeypatch):
    client, blender, _, _ = setup
    blender.fail = PrevizError('Blender could not render this previz.')
    failed = post(client).json()
    record = client.get(f"/api/projects/film-a/previz/{failed['id']}").json()
    assert record['status'] == 'failed' and record['error'] == 'Blender could not render this previz.'
    assert record['video_url'] is None
    # The same request does not render again ...
    assert client.post('/api/projects/film-a/previz', json={'request_id': failed['id'], 'angle': 'three_quarter_right'}
                       ).json()['status'] == 'failed'
    assert len(blender.calls) == 1
    # ... a new one does.
    blender.fail = None
    retried = post(client).json()
    assert client.get(f"/api/projects/film-a/previz/{retried['id']}").json()['status'] == 'complete'
    assert pv._rendering == set()


def test_an_unexpected_error_is_recorded_without_its_details(setup):
    client, blender, _, _ = setup
    blender.fail = KeyError('internal detail')
    item_id = post(client).json()['id']
    record = client.get(f'/api/projects/film-a/previz/{item_id}').json()
    assert record['status'] == 'failed' and record['error'] == 'The previz could not be rendered.'


def test_a_render_interrupted_by_a_restart_reads_as_failed(setup):
    client, *_ = setup
    item = {'id': str(uuid.uuid4()), 'project': 'film-a', 'kind': 'video', 'status': 'running', 'previz': True,
            'backend': 'previz'}
    flow.put(item)
    record = client.get(f"/api/projects/film-a/previz/{item['id']}").json()
    assert record['status'] == 'failed' and 'Request it again' in record['error']
    assert flow.get('film-a', item['id'])['status'] == 'failed'


# ---- indistinguishable from any other video ----------------------------------------

def _finished(client):
    item_id = post(client, duration_s=3, aspect_ratio='16:9').json()['id']
    assert client.get(f'/api/projects/film-a/previz/{item_id}').json()['status'] == 'complete'
    return item_id


def test_listed_and_served_like_any_video(setup):
    client, *_ = setup
    item_id = _finished(client)
    listed, = client.get('/api/projects/film-a/videos').json()['items']
    assert listed['id'] == item_id and listed['kind'] == 'video' and listed['status'] == 'complete'
    media = client.get(listed['video_url'])
    assert media.status_code == 200 and media.headers['content-type'] == 'video/mp4'
    assert client.get('/api/projects/film-b/videos').json()['items'] == []


def test_usable_in_a_sequence(setup):
    client, *_ = setup
    item_id = _finished(client)
    clip = {'id': 'c1', 'takes': [{'media_id': item_id, 'source_in': 0, 'source_out': 72}],
            'active': 0, 'mute': False, 'gain_db': 0.0}
    response = client.post('/api/projects/film-a/sequence/commands',
                           json={'base_revision': 0, 'commands': [{'op': 'insert_clip', 'index': 0, 'clip': clip}]})
    assert response.status_code == 200, response.text
    media = response.json()['media'][item_id]
    assert media['kind'] == 'video' and media['frames'] == 72
    assert (media['width'], media['height'], media['has_audio']) == (854, 480, False)


def test_an_editing_proxy_is_built_from_it(setup, monkeypatch):
    client, *_ = setup
    monkeypatch.setattr(proxy, '_spawn', lambda target, *args: target(*args))
    proxy._building.clear()
    proxy._failed.clear()
    item_id = _finished(client)
    base = f'/api/projects/film-a/film-media/{item_id}'
    assert client.get(base + '/proxy?rate=24').status_code == 202
    built = client.get(base + '/proxy?rate=24')
    assert built.status_code == 200 and built.headers['content-type'] == 'video/mp4'
    info = client.get(base + '/proxy-info?rate=24').json()
    assert info['status'] == 'ready' and info['frames'] == 72
    assert (info['width'], info['height'], info['has_source_audio']) == (854, 480, False)


# ---- the real thing ---------------------------------------------------------------

@pytest.mark.skipif(find_blender() is None, reason='Blender not installed (or MOVIECREW_BLENDER not set)')
def test_real_blender_post_to_proxy(setup, monkeypatch):
    client, _, _, tmp_path = setup
    monkeypatch.setattr(pv, 'render_previz', importlib.import_module('moviecrew.previz').render_previz)
    monkeypatch.setattr(pv, 'find_blender', find_blender)
    monkeypatch.setattr(proxy, '_spawn', lambda target, *args: target(*args))
    proxy._building.clear()
    proxy._failed.clear()
    item_id = post(client, angle='high_three_quarter_left', move='orbit_right', duration_s=1).json()['id']
    record = client.get(f'/api/projects/film-a/previz/{item_id}').json()
    assert record['status'] == 'complete', record.get('error')
    assert (record['width'], record['height']) == (854, 480)
    assert record['duration_s'] == pytest.approx(1.0, abs=0.05)
    base = f'/api/projects/film-a/film-media/{item_id}'
    assert client.get(base + '/proxy?rate=24').status_code == 202
    assert client.get(base + '/proxy?rate=24').status_code == 200
    assert client.get(base + '/proxy-info?rate=24').json()['frames'] == 24
    # Nothing but the clip and its proxy is left behind.
    media = tmp_path / 'film-a' / 'film_media'
    assert sorted(p.name for p in media.iterdir()) == sorted(['proxies', f'{item_id}.mp4'])


# ---- restarts and resume never treat a previz as a provider job ---------------------

def _unfinished_previz(status):
    item = {'id': str(uuid.uuid4()), 'project': 'film-a', 'kind': 'video', 'status': status, 'previz': True,
            'backend': 'previz', 'model': 'Blender previz', 'offline': False}
    flow.put(item)
    return item


@pytest.mark.parametrize('status', ['queued', 'running'])
def test_recover_fails_an_interrupted_previz_instead_of_launching_it(setup, monkeypatch, status):
    fake, _ = portal._render_client()
    launches = []
    monkeypatch.setattr(flow, 'launch', lambda *args: launches.append(args))
    item = _unfinished_previz(status)
    done = _unfinished_previz('complete')
    flow.recover()
    record = flow.get('film-a', item['id'])
    assert record['status'] == 'failed'
    assert record['error'] == 'The app stopped before this previz finished. Request it again.'
    assert flow.get('film-a', done['id'])['status'] == 'complete'
    assert launches == [] and not fake.submitted


def test_recover_still_relaunches_other_unfinished_videos(setup, monkeypatch):
    launches = []
    monkeypatch.setattr(flow, 'launch', lambda *args: launches.append(args))
    other = {'id': str(uuid.uuid4()), 'project': 'film-a', 'kind': 'video', 'status': 'queued', 'backend': 'fake'}
    flow.put(other)
    _unfinished_previz('queued')
    flow.recover()
    assert launches == [('film-a', other['id'])]


@pytest.mark.parametrize('status', ['queued', 'running', 'waiting', 'complete', 'failed'])
def test_resume_refuses_a_previz(setup, monkeypatch, status):
    client, *_ = setup
    fake, _ = portal._render_client()
    launches = []
    monkeypatch.setattr(flow, 'launch', lambda *args: launches.append(args))
    item = _unfinished_previz(status)
    response = client.post(f"/api/projects/film-a/videos/{item['id']}/resume")
    assert response.status_code == 409
    assert response.json()['detail'] == 'A previz cannot be resumed. Request the previz again.'
    assert launches == [] and not fake.submitted
    assert flow.get('film-a', item['id'])['status'] == status
