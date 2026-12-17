"""Pipelines: Marketing (UGC, creator, ad), Short stories and Movies."""
import importlib
import shutil
import subprocess
import uuid

import pytest
from fastapi.testclient import TestClient

from moviecrew import formats, projects
from moviecrew.agents import CinematographerAgent
from moviecrew.brief import BriefedLLM
from moviecrew.crew import MovieCrew
from moviecrew.image import MockImageProvider
from moviecrew.mock import MockLLMClient
from moviecrew.render import FakeRenderClient
from moviecrew.studio import Stage, StudioSession
from moviecrew.portal import film_workflow as flow
from moviecrew.portal import overlays

portal = importlib.import_module('moviecrew.portal.app')

UGC = {'concept': 'Serum ad', 'flow': 'ugc',
       'flow_details': {'product': 'GlowLab serum', 'benefit': 'brighter skin', 'cta': 'Shop now'}}


def test_film_brief_gets_no_pipeline_guidance():
    assert formats.of_brief({}).id == 'film'
    assert formats.of_brief({'flow': 'nonsense'}).id == 'film'
    for role in ('director', 'writer', 'cinematographer', 'prompter'):
        assert formats.guidance({'film_type': 'Short film'}, role) == ''


def test_every_crew_role_gets_its_pipeline_guidance():
    seen = {}

    class Recording(MockLLMClient):
        def complete_json(self, *, task, system, user):
            seen[task] = system
            return super().complete_json(task=task, system=system, user=user)
    MovieCrew(BriefedLLM(Recording(), UGC), **formats.crew_options(UGC)).make('Serum ad')
    assert 'Project flow: UGC ad' in seen['director'] and 'hook, problem, demo, proof, cta' in seen['director']
    assert 'spoken_line' in seen['cinematographer'] and 'Product: GlowLab serum' in seen['cinematographer']
    assert 'between 3 and 8 seconds' in seen['cinematographer']
    assert 'Do not render on_screen_text' in seen['prompter']


def test_short_form_crew_shoots_vertical_and_film_stays_landscape():
    vertical = MovieCrew(MockLLMClient(), **formats.crew_options(UGC)).make('Serum ad')
    assert {i.aspect_ratio for i in vertical.render_plan.intents} == {'9:16'}
    film = MovieCrew(MockLLMClient()).make('A keeper.')
    assert {i.aspect_ratio for i in film.render_plan.intents} == {'16:9'}


def test_cinematographer_wording_is_unchanged_for_a_film():
    film = CinematographerAgent(MockLLMClient())
    assert film.system_prompt == CinematographerAgent.system_prompt
    ad = CinematographerAgent(MockLLMClient(), min_shot_s=2, max_shot_s=6)
    assert 'between 2 and 6 seconds' in ad.system_prompt and 'between 5 and 15' not in ad.system_prompt


def test_brief_details_keep_only_this_pipelines_fields():
    clean = formats.clean_details(formats.get('ugc'), {'product': ' Serum ', 'offer': 'ignored', 'cta': ''})
    assert clean == {'product': 'Serum'}
    assert formats.product_prop({'flow_details': {'product': 'Serum', 'benefit': 'glow'}}).id == 'product'
    assert formats.product_prop({}) is None


def test_catalogue_lists_three_pipelines():
    data = TestClient(portal.app).get('/api/flows').json()
    assert [f['id'] for f in data['families']] == ['marketing', 'stories', 'movies']
    by_family = {}
    for item in data['flows']:
        by_family.setdefault(item['family'], []).append(item['id'])
    assert by_family == {'movies': ['film'], 'stories': ['short_film', 'micro_drama'],
                         'marketing': ['ugc', 'creator', 'ad']}


def test_plan_stores_pipeline_and_its_defaults(tmp_path, monkeypatch):
    monkeypatch.setenv('MOVIECREW_PROJECTS_ROOT', str(tmp_path))
    monkeypatch.setattr(portal.threading, 'Thread', lambda **kw: type('T', (), {'start': lambda self: None})())
    client = TestClient(portal.app)
    assert client.post('/api/plan', json={'concept': 'x', 'backend': 'mock', 'flow': 'bogus'}).status_code == 400
    response = client.post('/api/plan', json={**UGC, 'backend': 'mock', 'film_type': 'Short film',
                                              'flow_details': {**UGC['flow_details'], 'brand': 'not a UGC field'}})
    session = portal._sessions.pop(response.json()['session_id'])
    brief = session.creative_brief
    assert brief['flow'] == 'ugc' and brief['film_type'] == 'UGC ad'
    assert brief['flow_details'] == UGC['flow_details']
    film = client.post('/api/plan', json={'concept': 'x', 'backend': 'mock'}).json()
    assert 'flow' not in portal._sessions.pop(film['session_id']).creative_brief


def test_overlay_plan_srt_and_wrap():
    from moviecrew.sequence import from_legacy_cut
    from moviecrew.schema import Shot
    shots = {'a': Shot(id='s1', scene_id='sc', description='d', duration_s=2, on_screen_text='Stop scrolling',
                       spoken_line='I tried everything.'),
             'b': Shot(id='s2', scene_id='sc', description='d', duration_s=2)}
    seq = from_legacy_cut({'clips': [{'video_id': 'a', 'end': 2}, {'video_id': 'b', 'end': 3}], 'aspect_ratio': '9:16'})
    brief = {'flow': 'ugc', 'flow_details': {'cta': 'Shop now'}}
    plan = overlays.plan(brief, seq, shots.get)
    assert plan['headlines'] == [{'start': 0.0, 'end': 2.0, 'text': 'Stop scrolling'}]
    assert plan['captions'][0]['text'] == 'I tried everything.'
    assert plan['cta']['text'] == 'Shop now' and plan['cta']['end'] == 5.0 and plan['cta']['start'] == 2.5
    assert '00:00:00,000 --> 00:00:02,000\nI tried everything.' in overlays.srt(plan)
    assert overlays.plan({}, seq, shots.get) is None
    assert overlays.wrap('one two three four', 9) == 'one two\nthree\nfour'


def _has_drawtext():
    if not shutil.which('ffmpeg'):
        return False
    out = subprocess.run(['ffmpeg', '-hide_banner', '-filters'], capture_output=True, text=True).stdout
    return ' drawtext ' in out


@pytest.mark.skipif(not _has_drawtext() or not shutil.which('ffprobe'), reason='ffmpeg with drawtext required')
def test_short_form_export_burns_captions_and_writes_subtitles(tmp_path, monkeypatch):
    monkeypatch.setenv('MOVIECREW_PROJECTS_ROOT', str(tmp_path / 'db'))
    monkeypatch.setattr(portal, '_render_client', lambda: (FakeRenderClient(), None))
    monkeypatch.setattr(flow, 'launch', lambda *args: None)
    project = MovieCrew(BriefedLLM(MockLLMClient(), UGC), **formats.crew_options(UGC)).make('Serum ad')
    first = project.scenes[0].shots[0]
    first.on_screen_text, first.spoken_line = 'Stop: it\'s 50% off!', 'Honestly, it works.'
    s = StudioSession('ugc-film', Stage.SHOT_DEFS, project, str(tmp_path / 'ugc'), MockImageProvider(),
                      backend='mock', creative_brief={**UGC, 'flow_details': dict(UGC['flow_details'])})
    s.produce()
    projects.save(s)
    portal._sessions['ugc-film'] = s
    flow.init()
    client = TestClient(portal.app)
    try:
        assert client.get('/api/projects/ugc-film/cut').json()['aspect_ratio'] == '9:16'
        board = next(f for f in s.board if f.shot_id == first.id)
        req = dict(request_id=str(uuid.uuid4()), shot_id=first.id, frame_id=board.version_id, prompt='p',
                   model='fake/model', duration_s=1, aspect_ratio='9:16', resolution='480p')
        assert client.post('/api/projects/ugc-film/videos', json=req).status_code == 200
        flow.work('ugc-film', req['request_id'])
        assert client.put('/api/projects/ugc-film/cut', json={
            'clips': [{'video_id': req['request_id'], 'end': 1}], 'aspect_ratio': '9:16'}).status_code == 200
        export = client.post('/api/projects/ugc-film/exports').json()
        flow.work('ugc-film', export['id'])
        done = flow.get('ugc-film', export['id'])
        assert done['status'] == 'complete', done.get('error')
        assert not done.get('overlay_note'), done.get('overlay_note')
        assert done['overlay']['cta']['text'] == 'Shop now'
        listed = next(i for i in client.get('/api/projects/ugc-film/videos').json()['items'] if i['id'] == export['id'])
        srt = client.get(listed['captions_url'])
        assert srt.status_code == 200 and 'Honestly, it works.' in srt.text and 'Shop now' in srt.text
        duration, audio, width, height = flow.probe(done['path'])
        assert height > width and .9 < duration < 1.4
        plain = client.post('/api/projects/ugc-film/exports?captions=false').json()
        assert 'overlay' not in flow.get('ugc-film', plain['id'])
    finally:
        portal._sessions.pop('ugc-film', None)
