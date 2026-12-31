"""Server-side placement of a finished video on the timeline (portal/placement.py)."""
import importlib
import shutil
import uuid

import pytest
from fastapi.testclient import TestClient

from moviecrew import projects
from moviecrew.crew import MovieCrew
from moviecrew.image import MockImageProvider
from moviecrew.mock import MockLLMClient
from moviecrew.render import FakeRenderClient
from moviecrew.studio import Stage, StudioSession
from moviecrew.portal import film_workflow as flow
from moviecrew.portal import placement, sequences

portal = importlib.import_module('moviecrew.portal.app')
needs_ffmpeg = pytest.mark.skipif(not shutil.which('ffmpeg') or not shutil.which('ffprobe'), reason='ffmpeg required')


@pytest.fixture
def setup(tmp_path, monkeypatch):
    monkeypatch.setenv('MOVIECREW_PROJECTS_ROOT', str(tmp_path / 'db'))
    fake = FakeRenderClient()
    monkeypatch.setattr(portal, '_render_client', lambda: (fake, None))
    s = StudioSession('film-a', Stage.SHOT_DEFS, MovieCrew(MockLLMClient()).make('A keeper.'), str(tmp_path / 'film-a'),
                      MockImageProvider(), backend='mock')
    s.produce()
    projects.save(s)
    portal._sessions['film-a'] = s
    flow.init()
    yield TestClient(portal.app), s
    portal._sessions.pop('film-a', None)


def finished(place, duration_s=2.0, **extra):
    item = {'id': str(uuid.uuid4()), 'project': 'film-a', 'kind': 'video', 'status': 'complete', 'duration_s': duration_s,
            'width': 64, 'height': 64, 'place': place, 'spec': {'aspect_ratio': '9:16', 'resolution': '720p'}, **extra}
    flow.put(item)
    return item


def primary():
    return sequences.current('film-a').sequence.primary


def test_first_clip_is_appended_and_sets_the_canvas_from_the_request(setup):
    item = finished({'mode': 'append', 'clip_id': ''}, shot_id='sc1-sh1')
    placement.place('film-a', item)
    seq = sequences.current('film-a').sequence
    assert [c.id for c in seq.primary] == [placement.clip_id_for(item['id'])]
    assert seq.canvas.aspect_ratio == '9:16' and seq.canvas.fit == 'cover'
    take = seq.primary[0].take
    assert (take.source_in, take.source_out) == (0, 48)
    assert seq.primary[0].story_shot == 'sc1-sh1'
    assert flow.get('film-a', item['id'])['placed_clip_id'] == seq.primary[0].id


def test_after_and_before_drop_the_shared_boundary_frame(setup):
    first = finished({'mode': 'append'})
    placement.place('film-a', first)
    anchor = placement.clip_id_for(first['id'])
    after = finished({'mode': 'after', 'clip_id': anchor})
    before = finished({'mode': 'before', 'clip_id': anchor})
    placement.place('film-a', after)
    placement.place('film-a', before)
    clips = primary()
    assert [c.id for c in clips] == [placement.clip_id_for(before['id']), anchor, placement.clip_id_for(after['id'])]
    assert (clips[0].take.source_in, clips[0].take.source_out) == (0, 47)
    assert (clips[2].take.source_in, clips[2].take.source_out) == (1, 48)


def test_placing_twice_inserts_once_and_a_missing_target_appends(setup):
    item = finished({'mode': 'after', 'clip_id': 'gone'})
    placement.place('film-a', item)
    placement.place('film-a', item)
    assert len(primary()) == 1
    assert sequences.current('film-a').revision == 1


def test_a_concurrent_edit_is_retried_against_the_latest_revision(setup, monkeypatch):
    first = finished({'mode': 'append'})
    placement.place('film-a', first)
    real_commit, calls = sequences.commit, []

    def racing(project, base_revision, *args, **kwargs):
        calls.append(base_revision)
        if len(calls) == 1:
            raise sequences.Conflict(sequences.current(project))
        return real_commit(project, base_revision, *args, **kwargs)
    monkeypatch.setattr(sequences, 'commit', racing)
    second = finished({'mode': 'append'})
    placement.place('film-a', second)
    assert len(calls) == 2 and len(primary()) == 2


def test_requests_without_place_are_never_placed(setup):
    item = finished(None)
    placement.place('film-a', item)
    assert primary() == ()


def test_video_request_stores_the_place_instruction(setup, monkeypatch):
    client, s = setup
    fake = portal._render_client()[0]
    monkeypatch.setattr(fake, 'name', 'test-live')
    monkeypatch.setattr(flow, 'launch', lambda *args: None)
    req = dict(request_id=str(uuid.uuid4()), shot_id=s.board[0].shot_id, frame_id='', reference_mode='text',
               prompt='A lighthouse at dusk', model='fake/model', duration_s=1, aspect_ratio='16:9', resolution='480p',
               place={'mode': 'append'})
    response = client.post('/api/projects/film-a/videos', json=req)
    assert response.status_code == 200, response.text
    assert flow.get('film-a', req['request_id'])['place'] == {'mode': 'append', 'clip_id': ''}
    bad = {**req, 'request_id': str(uuid.uuid4()), 'place': {'mode': 'sideways'}}
    assert client.post('/api/projects/film-a/videos', json=bad).status_code == 422


@needs_ffmpeg
def test_a_finished_job_is_placed_when_it_completes(setup, tmp_path):
    import subprocess
    source = tmp_path / 'source.mp4'
    subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=64x64:rate=24', '-t', '1',
                    '-pix_fmt', 'yuv420p', str(source)], check=True)
    item = {'id': str(uuid.uuid4()), 'project': 'film-a', 'kind': 'video', 'status': 'queued', 'backend': 'upload',
            'source_path': str(source), 'place': {'mode': 'append', 'clip_id': ''}}
    flow.put(item)
    flow.work('film-a', item['id'])
    done = flow.get('film-a', item['id'])
    assert done['status'] == 'complete', done.get('error')
    assert [c.id for c in primary()] == [placement.clip_id_for(item['id'])]
