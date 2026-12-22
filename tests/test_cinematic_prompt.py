import importlib
import json
import time

import pytest
from fastapi.testclient import TestClient

portal = importlib.import_module('moviecrew.portal.app')


def plan(client):
    sid = client.post('/api/plan', json={'concept': 'A tea seller in the rain', 'backend': 'mock'}).json()['session_id']
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        if client.get('/api/projects/' + sid).json()['status'] not in ('queued', 'running'):
            return sid
        time.sleep(.01)
    pytest.fail('Planning did not finish')


@pytest.fixture
def setup(tmp_path, monkeypatch):
    monkeypatch.setenv('MOVIECREW_PROJECTS_ROOT', str(tmp_path / 'projects'))
    client = TestClient(portal.app)
    sid = plan(client)
    calls = []

    class Writer:
        def complete_json(self, *, task, system, user):
            calls.append({'task': task, 'system': system, 'user': json.loads(user)})
            return {'prompt': '  Low-angle medium shot,\n rain on the tin roof.  '}

    built = []
    monkeypatch.setattr(portal, '_build_llm', lambda backend: built.append(backend) or Writer())
    monkeypatch.setattr(portal, '_default_backend', lambda: 'anthropic')
    return client, sid, calls, built


def test_rewrites_with_cast_style_and_tool(setup):
    client, sid, calls, built = setup
    s = portal._sessions[sid]
    hero = s.project.bible.characters[0]
    s.image_references.append({'id': 'ref1', 'name': hero.name + ' · Front view', 'path': '/nope.png'})
    r = client.post(f'/api/projects/{sid}/cinematic-prompt', json={
        'prompt': 'he pours tea', 'tool': 'new-clip', 'reference_ids': ['ref1'], 'duration_s': 5, 'aspect_ratio': '16:9'})
    assert r.status_code == 200, r.text
    assert r.json() == {'prompt': 'Low-angle medium shot, rain on the tin roof.', 'backend': 'anthropic'}
    assert built == ['anthropic']
    sent = calls[0]
    assert sent['task'] == 'prompter'
    assert sent['user']['note'] == 'he pours tea'
    assert sent['user']['characters_in_shot'] == [{'name': hero.name, 'description': hero.description}]
    assert sent['user']['film']['style'] == s.project.bible.style
    assert sent['user']['clip_seconds'] == 5
    assert 'character reference' in sent['user']['shot_kind']


def test_extend_and_motion_notes(setup):
    client, sid, calls, _ = setup
    r = client.post(f'/api/projects/{sid}/cinematic-prompt', json={'prompt': 'she runs', 'tool': 'extend-after', 'motion_copied': True})
    assert r.status_code == 200
    user = calls[0]['user']
    assert "last frame" in user['shot_kind']
    assert user['motion_copied_from_reference_clip'] is True
    assert 'film_characters' in user


def test_no_story_provider(setup, monkeypatch):
    client, sid, _, _ = setup
    monkeypatch.setattr(portal, '_default_backend', lambda: '')
    r = client.post(f'/api/projects/{sid}/cinematic-prompt', json={'prompt': 'x'})
    assert r.status_code == 400
    assert 'story provider' in r.json()['detail']


def test_provider_failure_and_empty_answer(setup, monkeypatch):
    client, sid, _, _ = setup

    class Empty:
        def complete_json(self, **kw):
            return {'prompt': ''}
    monkeypatch.setattr(portal, '_build_llm', lambda backend: Empty())
    r = client.post(f'/api/projects/{sid}/cinematic-prompt', json={'prompt': 'x'})
    assert r.status_code == 502
    assert client.post(f'/api/projects/{sid}/cinematic-prompt', json={'prompt': ''}).status_code == 422
    assert client.post(f'/api/projects/{sid}/cinematic-prompt', json={'prompt': 'x', 'tool': 'upscale'}).status_code == 422
