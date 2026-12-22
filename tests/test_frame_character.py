"""Make a character from a frame: crop a person out of a clip and add them to the cast."""
import importlib
import shutil
import subprocess
import uuid

import pytest
from fastapi.testclient import TestClient

from moviecrew import projects
from moviecrew.crew import MovieCrew
from moviecrew.image import MockImageProvider
from moviecrew.mock import MockLLMClient
from moviecrew.portal import film_workflow as flow
from moviecrew.portal import frame_character as fc
from moviecrew.render import FakeRenderClient
from moviecrew.studio import Stage, StudioSession

portal = importlib.import_module('moviecrew.portal.app')
needs_ffmpeg = pytest.mark.skipif(not shutil.which('ffmpeg'), reason='needs ffmpeg')


@pytest.fixture
def setup(tmp_path, monkeypatch):
    monkeypatch.setenv('MOVIECREW_PROJECTS_ROOT', str(tmp_path / 'db'))
    monkeypatch.delenv(fc.OPENROUTER_KEY_ENV, raising=False)
    monkeypatch.setattr(portal, '_render_client', lambda: (FakeRenderClient(), None))
    s = StudioSession('film-a', Stage.SHOT_DEFS, MovieCrew(MockLLMClient()).make('A keeper.'), str(tmp_path / 'film-a'),
                      MockImageProvider(), backend='mock')
    s.produce()
    projects.save(s)
    portal._sessions['film-a'] = s
    flow.init()
    yield TestClient(portal.app), tmp_path, s
    portal._sessions.pop('film-a', None)


def add_video(tmp_path):
    """A 320x180 clip: blue on the left half, red on the right."""
    path = tmp_path / f'{uuid.uuid4().hex}.mp4'
    subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=160x180:r=24:d=2',
                    '-f', 'lavfi', '-i', 'color=c=red:s=160x180:r=24:d=2', '-filter_complex', 'hstack',
                    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', str(path)], check=True)
    item = dict(id=str(uuid.uuid4()), project='film-a', kind='video', status='complete', path=str(path),
                duration_s=2.0, width=320, height=180, has_audio=False, offline=False, shot_id='s1', created=0)
    flow.put(item)
    return item


def body(video_id, **extra):
    data = dict(video_id=video_id, time_s=1.0, box=dict(x=0.6, y=0.2, w=0.3, h=0.6), name='Tea seller', model='offline')
    data.update(extra)
    return data


def test_padded_box_grows_and_stays_inside_the_frame():
    x, y, w, h = fc.padded(fc.Box(x=0.0, y=0.5, w=0.5, h=0.5))
    assert (x, y) == (0.0, pytest.approx(0.44))
    assert x + w <= 1 and y + h <= 1.0 + 1e-9
    assert w == pytest.approx(0.56)


def test_crop_filter_is_in_even_pixels_inside_the_frame():
    text = fc.crop_filter(fc.Box(x=0.9, y=0.9, w=0.1, h=0.1), 1281, 721)
    w, h, x, y = map(int, text.removeprefix('crop=').split(':'))
    assert w % 2 == 0 and h % 2 == 0
    assert x + w <= 1281 and y + h <= 721


def test_box_must_lie_inside_the_frame(setup):
    client, tmp_path, _ = setup
    response = client.post('/api/projects/film-a/frame-character', json=body('x', box=dict(x=0.8, y=0, w=0.5, h=0.5)))
    assert response.status_code == 422


@needs_ffmpeg
def test_crop_becomes_a_character_with_an_offline_sheet(setup):
    client, tmp_path, s = setup
    video = add_video(tmp_path)
    before = len(s.project.bible.characters)
    response = client.post('/api/projects/film-a/frame-character', json=body(video['id']))
    assert response.status_code == 200, response.text
    data = response.json()
    assert data['error'] is None
    assert len(s.project.bible.characters) == before + 1
    sheet = s.world_sheets[data['key']]
    assert sheet['name'] == 'Tea seller' and sheet['kind'] == 'characters'
    assert sheet['approved_version'] == sheet['version']
    # The crop and the drawn sheet are both references; the sheet is what shots use.
    assert data['crop_id'] in sheet['reference_ids'] and data['sheet_id'] in sheet['reference_ids']
    assert data['reference_ids'] == [data['sheet_id']]
    crop = next(r for r in s.image_references if r['id'] == data['crop_id'])
    assert crop['name'] == 'Tea seller · From the film'
    # The box was on the red half, so the crop is red, about 0.38 x 0.74 of the frame.
    probe = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height',
                            '-of', 'csv=p=0', crop['path']], capture_output=True, text=True, check=True).stdout.strip()
    width, height = map(int, probe.split(','))
    assert abs(width - 0.372 * 320) <= 4 and abs(height - 0.744 * 180) <= 4
    pixel = subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', crop['path'], '-vf', 'crop=1:1:10:10', '-f', 'rawvideo',
                            '-pix_fmt', 'rgb24', '-'], capture_output=True, check=True).stdout
    assert pixel[0] > 200 and pixel[2] < 60
    # It reaches the editor's character list.
    assert any(r['id'] == data['crop_id'] for r in client.get('/api/projects/film-a').json().get('image_references', []))


@needs_ffmpeg
def test_crop_only_when_no_model(setup):
    client, tmp_path, s = setup
    video = add_video(tmp_path)
    data = client.post('/api/projects/film-a/frame-character', json=body(video['id'], model='')).json()
    assert data['sheet_id'] is None and data['reference_ids'] == [data['crop_id']]


@needs_ffmpeg
def test_paid_model_needs_openrouter_and_nothing_is_added(setup):
    client, tmp_path, s = setup
    video = add_video(tmp_path)
    before = (len(s.project.bible.characters), len(s.image_references))
    response = client.post('/api/projects/film-a/frame-character', json=body(video['id'], model='google/some-image-model'))
    assert response.status_code == 400 and 'OpenRouter' in response.json()['detail']
    assert (len(s.project.bible.characters), len(s.image_references)) == before


@needs_ffmpeg
def test_moment_past_the_end_is_refused(setup):
    client, tmp_path, _ = setup
    video = add_video(tmp_path)
    response = client.post('/api/projects/film-a/frame-character', json=body(video['id'], time_s=9))
    assert response.status_code == 400


def test_offline_estimate_is_free_and_paid_needs_a_key(setup):
    client, _, _ = setup
    assert client.post('/api/projects/film-a/frame-character/estimate', json={'model': 'offline'}).json()['estimated_cost_usd'] == 0
    assert client.post('/api/projects/film-a/frame-character/estimate', json={'model': 'x/y'}).status_code == 400
