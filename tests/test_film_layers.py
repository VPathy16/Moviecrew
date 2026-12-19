"""AI edit layers: the range job (film_layers) and the export that composites them."""
import importlib
import shutil
import subprocess
import uuid
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from moviecrew import projects
from moviecrew.crew import MovieCrew
from moviecrew.image import MockImageProvider
from moviecrew.mock import MockLLMClient
from moviecrew.portal import film_layers as layers
from moviecrew.portal import film_workflow as flow
from moviecrew.render import FakeRenderClient, JobStatus, RenderJob
from moviecrew.sequence import Clip, FrameRate, LaneClip, Take
from moviecrew.studio import Stage, StudioSession

portal = importlib.import_module('moviecrew.portal.app')
needs_ffmpeg = pytest.mark.skipif(not shutil.which('ffmpeg'), reason='needs ffmpeg')


@pytest.fixture
def setup(tmp_path, monkeypatch):
    monkeypatch.setenv('MOVIECREW_PROJECTS_ROOT', str(tmp_path / 'db'))
    monkeypatch.delenv(layers.OPENROUTER_KEY_ENV, raising=False)
    monkeypatch.setattr(portal, '_render_client', lambda: (FakeRenderClient(), None))
    for name in ('film-a', 'film-b'):
        s = StudioSession(name, Stage.SHOT_DEFS, MovieCrew(MockLLMClient()).make('A keeper.'), str(tmp_path / name),
                          MockImageProvider(), backend='mock')
        s.produce()
        projects.save(s)
        portal._sessions[name] = s
    flow.init()
    yield TestClient(portal.app), tmp_path
    portal._sessions.pop('film-a', None)
    portal._sessions.pop('film-b', None)


def colour_clip(path, colour, seconds=2, size='320x180', audio=True):
    args = ['ffmpeg', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', f'color=c={colour}:s={size}:r=24:d={seconds}']
    if audio:
        args += ['-f', 'lavfi', '-i', f'sine=d={seconds}', '-shortest']
    subprocess.run([*args, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', str(path)], check=True)
    return path


def add_video(tmp_path, project='film-a', colour='red', offline=False, **extra):
    path = colour_clip(tmp_path / f'{uuid.uuid4().hex}.mp4', colour)
    item = dict(id=str(uuid.uuid4()), project=project, kind='video', status='complete', path=str(path),
                duration_s=2.0, width=320, height=180, has_audio=True, offline=offline, shot_id='s1', created=0)
    item.update(extra)
    flow.put(item)
    return item


def relight(video_id, **extra):
    body = dict(request_id=str(uuid.uuid4()), video_id=video_id, operation='relight', start=0.5, end=1.5,
                model='offline', preset='Golden hour',
                lights=[dict(color='#ffb05a', az=-65, el=10, brightness=85, softness=55)])
    body.update(extra)
    return body


# ---- prompts ---------------------------------------------------------------------


def test_relight_prompt_describes_each_light_and_keeps_the_rest():
    lights = [layers.Light(color='#ffb05a', az=-65, el=10, brightness=85, softness=55),
              layers.Light(color='#7fa8ff', az=165, el=12, brightness=30, softness=10)]
    text = layers.relight_prompt(lights, 'dusty air')
    assert text.startswith('Relight this shot. Change only the lighting.')
    assert 'the key light: strong warm amber light (#FFB05A) from the front left, at eye level, soft' in text
    assert 'a rim light: subtle blue light (#7FA8FF) from directly behind the subject, at eye level, hard' in text
    assert 'Dusty air.' not in text and 'dusty air.' in text
    assert layers.KEEP in text


@pytest.mark.parametrize('colour,name', [('#ffffff', 'neutral white'), ('#fff1dc', 'warm white'), ('#e8eef5', 'cool white'),
                                         ('#ff2e9a', 'magenta'), ('#22d3ff', 'cyan'), ('#ff1838', 'red')])
def test_colour_names(colour, name):
    assert layers.colour_name(colour) == name


def test_edit_prompt_asks_for_only_that_change():
    assert layers.edit_prompt('Make it snow outside.  ') == f'Make it snow outside. Change only what this asks for. {layers.KEEP}'


def test_price_reads_the_catalogue_and_applies_the_minimum():
    entry = {'pricing_skus': {'cents_per_second_output': '28', 'minimum_cents_per_generation': '56'}}
    assert layers.price('runway/aleph-2', entry) == (0.28, 0.56)
    assert layers.estimate('runway/aleph-2', 1, entry) == 0.56
    assert layers.estimate('runway/aleph-2', 5, entry) == 1.4
    # Unreadable catalogue: the fallback, never zero for a paid model.
    assert layers.estimate('black-forest-labs/flux-video-edit', 5) == 0.15
    assert layers.estimate('offline', 5) == 0


# ---- the request ---------------------------------------------------------------------


def test_options_offer_offline_without_a_key(setup):
    client, _ = setup
    body = client.get('/api/projects/film-a/layer-options').json()
    assert body['configured'] is False
    ids = [model['id'] for model in body['models']]
    assert ids[-1] == 'offline' and 'runway/aleph-2' in ids
    assert body['max_seconds'] == layers.MAX_SECONDS


def test_requests_are_checked_before_anything_runs(setup, monkeypatch, tmp_path):
    client, _ = setup
    launched = []
    monkeypatch.setattr(flow, 'launch', lambda *args: launched.append(args))
    video = add_video(tmp_path)
    post = lambda body, project='film-a': client.post(f'/api/projects/{project}/layers', json=body)  # noqa: E731
    assert post(relight(video['id']), 'film-b').status_code == 404
    assert post(relight(video['id'], end=2.5)).status_code == 400
    assert post(relight(video['id'], start=1.0, end=1.2)).status_code == 400
    assert post(relight(video['id'], lights=[])).status_code == 400
    assert post(relight(video['id'], operation='prompt_edit', prompt='  ')).status_code == 400
    assert post(relight(video['id'], lights=[dict(color='orange', az=0, el=0)])).status_code == 422
    assert post(relight(video['id'], model='some/other-model')).status_code == 400
    # Paid models need a key, storage and a real (not offline) shot.
    assert 'Connect OpenRouter' in post(relight(video['id'], model='runway/aleph-2')).json()['detail']
    monkeypatch.setenv(layers.OPENROUTER_KEY_ENV, 'test-key-not-real')
    offline_shot = add_video(tmp_path, offline=True)
    assert 'offline preview' in post(relight(offline_shot['id'], model='runway/aleph-2')).json()['detail']
    assert not launched

    body = relight(video['id'])
    first = post(body)
    assert first.status_code == 200
    assert post(body).json()['id'] == first.json()['id']  # the same request is the same job
    item = flow.get('film-a', body['request_id'])
    assert item['backend'] == layers.BACKEND_OFFLINE and item['estimate_usd'] == 0
    assert item['layer']['model_prompt'].startswith('Relight this shot')
    assert 'path' not in first.json()
    assert len(launched) == 1


@needs_ffmpeg
def test_offline_layer_is_a_silent_tinted_copy_of_the_range(setup, monkeypatch, tmp_path):
    client, _ = setup
    monkeypatch.setattr(flow, 'launch', lambda *args: None)  # run the job here, not also in a thread
    video = add_video(tmp_path, colour='gray')
    body = relight(video['id'])
    client.post('/api/projects/film-a/layers', json=body)
    flow.work('film-a', body['request_id'])
    item = flow.get('film-a', body['request_id'])
    assert item['status'] == 'complete', item.get('error')
    assert abs(item['duration_s'] - 1.0) < 0.1
    assert item['has_audio'] is False
    r, g, b = pixel(item['path'], 5)
    assert r > b + 30, 'tinted toward the warm key light'


@needs_ffmpeg
def test_paid_layer_submits_once_and_resumes_without_paying_again(setup, monkeypatch, tmp_path):
    client, _ = setup
    monkeypatch.setenv(layers.OPENROUTER_KEY_ENV, 'test-key-not-real')
    monkeypatch.setattr(layers, 'storage_ready', lambda: True)

    class Store:
        def put_reference(self, path, key):
            return type('Asset', (), {'url': 'https://media.example/' + key})()
    monkeypatch.setattr(portal, '_asset_store', lambda: Store())
    edited = colour_clip(tmp_path / 'edited.mp4', 'blue', seconds=1)
    submitted, polls = [], []

    from moviecrew import render_openrouter

    class Client:
        api_root = 'https://openrouter.ai/api/v1'

        def __init__(self, model=None, **kwargs):
            self.model = model

        def models(self):
            return [{'id': 'runway/aleph-2', 'supported_aspect_ratios': ['16:9', '9:16', '1:1'],
                     'pricing_skus': {'cents_per_second_output': '28', 'minimum_cents_per_generation': '56'}}]

        def _call(self, method, path, body):
            submitted.append(body)
            return {'id': 'job-1'}

        def poll(self, job_id):
            polls.append(job_id)
            if len(polls) == 1:
                return RenderJob(shot_id='s1', job_id=job_id, status=JobStatus.FAILED, raw=None)  # dropped connection
            return RenderJob(shot_id='s1', job_id=job_id, status=JobStatus.SUCCEEDED, cost=0.56, raw={})

        def fetch(self, job, out):
            shutil.copyfile(edited, out)
            return out
    monkeypatch.setattr(render_openrouter, 'OpenRouterRenderClient', Client)
    monkeypatch.setattr(layers, '_catalogue_read', 0.0)
    monkeypatch.setattr(flow, 'launch', lambda *args: None)

    video = add_video(tmp_path)
    body = relight(video['id'], model='runway/aleph-2')
    response = client.post('/api/projects/film-a/layers', json=body)
    assert response.status_code == 200, response.text
    assert response.json()['estimate_usd'] == 0.56
    flow.work('film-a', body['request_id'])
    item = flow.get('film-a', body['request_id'])
    assert item['status'] == 'waiting' and item['provider_id'] == 'job-1'
    flow.work('film-a', body['request_id'])
    item = flow.get('film-a', body['request_id'])
    assert item['status'] == 'complete', item.get('error')
    assert len(submitted) == 1, 'resuming polls the same job'
    sent = submitted[0]
    assert sent['model'] == 'runway/aleph-2' and sent['aspect_ratio'] == '16:9'
    assert sent['prompt'].startswith('Relight this shot')
    assert sent['input_references'][0]['video_url']['url'].endswith(f"layers/{body['request_id']}.mp4")
    assert item['cost'] == 0.56 and item['has_audio'] is False


def test_an_interrupted_submission_is_never_sent_again(setup, monkeypatch, tmp_path):
    monkeypatch.setenv(layers.OPENROUTER_KEY_ENV, 'test-key-not-real')
    from moviecrew import render_openrouter
    monkeypatch.setattr(render_openrouter, 'OpenRouterRenderClient', lambda **kwargs: object())  # any call would fail
    video = add_video(tmp_path)
    item = dict(id=str(uuid.uuid4()), project='film-a', kind='video', status='submitting', backend=layers.BACKEND_PAID,
                source_id=video['id'], model='runway/aleph-2', layer=dict(operation='relight', start=0, end=1, model_prompt='x'))
    flow.put(item)
    output = tmp_path / 'out.mp4'
    (output.with_suffix('.source.mp4')).write_bytes(b'already trimmed')
    assert layers.process(item, output) is False
    assert flow.get('film-a', item['id'])['status'] == 'uncertain'


# ---- export ------------------------------------------------------------------------------


def pixel(path, frame):
    out = subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', str(path), '-vf', f'select=eq(n\\,{frame}),crop=2:2:100:60,scale=1:1',
                          '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], capture_output=True, check=True).stdout
    return tuple(out[:3])


def test_clip_overlays_split_a_layer_at_a_cut():
    rate = FrameRate(24, 1)
    layer = LaneClip(id='l', media_id='m', source_in=0, source_out=24, anchor_id='a', offset=40, fade_in=6, fade_out=6)
    first = flow.clip_overlays([(layer, 40)], 0, 48, lambda media_id: '/x.mp4')
    second = flow.clip_overlays([(layer, 40)], 48, 48, lambda media_id: '/x.mp4')
    assert [(o.cut_from, o.cut_to, o.offset) for o in first] == [(0, 8, 40)]
    assert [(o.cut_from, o.cut_to, o.offset) for o in second] == [(8, 24, 0)]
    assert flow.clip_overlays([(layer, 40)], 100, 10, lambda media_id: '/x.mp4') == []
    chain = flow.overlay_filter(3, second[0], rate, 320, 180, 'contain')
    assert chain.startswith('[3:v:0]fps=fps=24/1')
    assert 'fade=t=in:s=0:n=6:alpha=1' in chain and 'fade=t=out:s=18:n=6:alpha=1' in chain
    assert 'trim=start_frame=8:end_frame=24' in chain and chain.endswith('setpts=PTS-STARTPTS+0/24/TB')


@needs_ffmpeg
def test_export_shows_the_layer_over_its_range_with_a_dissolve(setup, monkeypatch, tmp_path):
    client, _ = setup
    monkeypatch.setattr(flow, 'launch', lambda *args: None)  # run the export here, not in a thread
    shot = add_video(tmp_path, colour='red')
    layer = add_video(tmp_path, colour='blue')
    hidden = add_video(tmp_path, colour='green')
    sequence = {
        'version': 2, 'rate': {'num': 24, 'den': 1},
        'canvas': {'aspect_ratio': '16:9', 'fit': 'contain', 'resolution': '480p'},
        'primary': [{'id': 'a', 'takes': [{'media_id': shot['id'], 'source_in': 0, 'source_out': 48}], 'active': 0, 'mute': False, 'gain_db': 0}],
        'lanes': [
            {'id': 'v1', 'kind': 'video', 'name': 'AI 1', 'clips': [
                {'id': 'L', 'media_id': layer['id'], 'source_in': 0, 'source_out': 24, 'anchor_id': 'a', 'offset': 12,
                 'gain_db': 0, 'fade_in': 6, 'fade_out': 0, 'mute': False}]},
            {'id': 'v2', 'kind': 'video', 'name': 'AI 2', 'clips': [
                {'id': 'H', 'media_id': hidden['id'], 'source_in': 0, 'source_out': 48, 'anchor_id': 'a', 'offset': 0,
                 'gain_db': 0, 'fade_in': 0, 'fade_out': 0, 'mute': True}]},
        ],
    }
    current = client.get('/api/projects/film-a/sequence').json()
    commands = [{'op': 'insert_clip', 'index': 0, 'clip': sequence['primary'][0]}]
    for lane in sequence['lanes']:
        commands.append({'op': 'add_lane', 'lane': {**lane, 'clips': []}})
        commands += [{'op': 'add_lane_clip', 'lane_id': lane['id'], 'clip': clip} for clip in lane['clips']]
    saved = client.post('/api/projects/film-a/sequence/commands',
                        json={'base_revision': current['revision'], 'commands': commands})
    assert saved.status_code == 200, saved.text
    response = client.post('/api/projects/film-a/exports')
    assert response.status_code == 200, response.text
    export = flow.get('film-a', response.json()['id'])
    flow.work('film-a', export['id'])
    export = flow.get('film-a', export['id'])
    assert export['status'] == 'complete', export.get('error')
    before, dissolving, inside, after = (pixel(export['path'], n) for n in (5, 14, 24, 40))
    assert before[0] > 200 and before[2] < 40          # the shot
    assert inside[2] > 200 and inside[0] < 40          # the layer
    assert 40 < dissolving[2] < 200                    # half way through the dissolve
    assert after[0] > 200 and after[2] < 40            # the shot again; the hidden layer never shows
    assert export['has_audio'] is True


# ---- an area of the frame ----------------------------------------------------------------


def test_an_area_is_named_in_the_prompt_and_must_fit_the_frame():
    area = layers.Area(x=0.6, y=0.05, w=0.35, h=0.3)
    text = layers.area_sentence(area)
    assert text == ('Make the change only in the top right of the frame (from 60% to 95% across and 5% to 35% down); '
                    'leave everything outside that area exactly as it is.')
    assert 'the centre of the frame' in layers.area_sentence(layers.Area(x=0.3, y=0.3, w=0.4, h=0.4))
    assert layers.area_sentence(None) == ''
    with pytest.raises(ValueError):
        layers.Area(x=0.8, y=0, w=0.3, h=0.5)
    with pytest.raises(ValueError):
        layers.Area(x=0, y=0, w=0.01, h=0.5)


@needs_ffmpeg
def test_an_area_layer_changes_only_inside_it_and_can_be_moved_for_free(setup, monkeypatch, tmp_path):
    client, _ = setup
    monkeypatch.setattr(flow, 'launch', lambda *args: None)
    video = add_video(tmp_path, colour='gray')
    # The right half only, with a hard edge: the left half stays the original grey.
    body = relight(video['id'], area=dict(x=0.5, y=0, w=0.5, h=1, feather=0))
    response = client.post('/api/projects/film-a/layers', json=body)
    assert response.status_code == 200, response.text
    assert 'raw_path' not in response.json()
    assert 'top right' not in response.json()['layer']['model_prompt']
    assert 'from 50% to 100% across' in response.json()['layer']['model_prompt']
    flow.work('film-a', body['request_id'])
    item = flow.get('film-a', body['request_id'])
    assert item['status'] == 'complete', item.get('error')
    assert Path(item['raw_path']).is_file(), 'the edit is kept so the area can change later'
    left, right = pixel_at(item['path'], 5, 60), pixel_at(item['path'], 5, 260)
    assert abs(left[0] - left[2]) < 12, 'outside the area: the original grey'
    assert right[0] > right[2] + 30, 'inside the area: tinted'

    # Move it to the left half: free, no model, from the kept edit.
    moved = dict(request_id=str(uuid.uuid4()), area=dict(x=0, y=0, w=0.5, h=1, feather=0))
    assert client.post(f"/api/projects/film-b/layers/{body['request_id']}/area", json=moved).status_code == 404
    response = client.post(f"/api/projects/film-a/layers/{body['request_id']}/area", json=moved)
    assert response.status_code == 200, response.text
    assert response.json()['estimate_usd'] == 0 and response.json()['area_of'] == body['request_id']
    flow.work('film-a', moved['request_id'])
    copy = flow.get('film-a', moved['request_id'])
    assert copy['status'] == 'complete', copy.get('error')
    left, right = pixel_at(copy['path'], 5, 60), pixel_at(copy['path'], 5, 260)
    assert left[0] > left[2] + 30 and abs(right[0] - right[2]) < 12
    # And back to the whole frame.
    whole = dict(request_id=str(uuid.uuid4()), area=None)
    client.post(f"/api/projects/film-a/layers/{body['request_id']}/area", json=whole)
    flow.work('film-a', whole['request_id'])
    whole_item = flow.get('film-a', whole['request_id'])
    left, right = pixel_at(whole_item['path'], 5, 60), pixel_at(whole_item['path'], 5, 260)
    assert left[0] > left[2] + 30 and right[0] > right[2] + 30
    # Only finished layers have an area to change.
    plain = add_video(tmp_path)
    assert client.post(f"/api/projects/film-a/layers/{plain['id']}/area",
                       json=dict(request_id=str(uuid.uuid4()), area=None)).status_code == 400


def pixel_at(path, frame, x):
    out = subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', str(path), '-vf', f'select=eq(n\\,{frame}),crop=2:2:{x}:90,scale=1:1',
                          '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], capture_output=True, check=True).stdout
    return tuple(out[:3])
