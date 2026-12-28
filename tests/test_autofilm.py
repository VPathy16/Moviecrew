"""Logline to film: plan card, spend cap and an offline run to an export."""
import importlib
import shutil
import time

import pytest
from fastapi.testclient import TestClient

from moviecrew.mock import MockLLMClient
from moviecrew.render import FakeRenderClient
from moviecrew.portal import autofilm
from moviecrew.portal import film_workflow as flow

portal = importlib.import_module('moviecrew.portal.app')


class PricedFake(FakeRenderClient):
    """The offline renderer, with a per-clip price so the cap can be tested."""

    def __init__(self, price):
        super().__init__()
        self.price = price

    def estimate_cost(self, spec, *, model):
        return self.price


@pytest.fixture
def app(tmp_path, monkeypatch):
    monkeypatch.setenv('MOVIECREW_PROJECTS_ROOT', str(tmp_path / 'projects'))
    monkeypatch.setattr(portal, '_build_llm', lambda backend: MockLLMClient())
    fake = PricedFake(0.5)
    monkeypatch.setattr(portal, '_render_client', lambda: (fake, None))
    monkeypatch.setattr(autofilm, 'POLL_SECONDS', 0.02)
    flow.init()
    return TestClient(portal.app), fake


def wait(client, project, until, seconds=30):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        state = client.get(f'/api/projects/{project}/autofilm').json()
        if until(state):
            return state
        time.sleep(0.05)
    raise AssertionError(f'timed out: {state}')


def start(client, **extra):
    body = {'logline': 'A courier races the last train home.', 'flow': 'short_film', 'length_s': 30,
            'video_model': 'fake/model', 'image_model': 'offline', 'cap_usd': 10, 'backend': 'mock', **extra}
    response = client.post('/api/autofilm', json=body)
    assert response.status_code == 200, response.text
    project = response.json()['project']
    return project, wait(client, project, lambda s: s['stage'] in ('plan_ready', 'failed'))


def test_plan_card_has_timed_shots_counts_and_price(app):
    client, _ = app
    project, state = start(client)
    assert state['stage'] == 'plan_ready', state.get('error')
    card = state['plan']
    assert card['title'] and card['shots']
    assert card['shots'][0]['start'] == 0
    assert all(a['end'] == b['start'] for a, b in zip(card['shots'], card['shots'][1:]))
    assert card['clips'] == len(card['shots'])
    # fake/model takes no character references, so every shot gets a start frame.
    assert card['clip_mode'] == 'start frames'
    assert card['images'] >= len(card['shots'])
    assert card['estimate']['clips_usd'] == pytest.approx(0.5 * len(card['shots']))
    assert card['estimate']['high_usd'] >= card['estimate']['low_usd']


def test_spend_cap_pauses_before_passing_it(app):
    client, fake = app
    project, state = start(client, cap_usd=0.6)
    assert client.post(f'/api/projects/{project}/autofilm/run', json={'mode': 'full'}).status_code == 200
    state = wait(client, project, lambda s: s['stage'] in ('paused', 'failed', 'done'))
    assert state['stage'] == 'paused'
    assert 'cap' in state['error']
    assert state['spent_usd'] <= 0.6
    # The frame images are free offline; only the first clip fits under the cap.
    assert len(state['clips']) == 1
    wait(client, project, lambda s: all(c['status'] in ('complete', 'failed') for c in s['clips'].values()))


def test_references_only_stops_after_the_sheets(app):
    client, fake = app
    project, _ = start(client)
    client.post(f'/api/projects/{project}/autofilm/run', json={'mode': 'references'})
    state = wait(client, project, lambda s: s['stage'] in ('references_ready', 'failed'))
    assert state['stage'] == 'references_ready', state.get('error')
    world = client.get(f'/api/projects/{project}/world').json()
    assert world['ready'] and all(sheet['reference_ids'] for sheet in world['sheets'])
    assert not state['clips']


def test_unpriced_video_model_is_refused(app):
    client, fake = app
    fake.price = None
    project, _ = start(client)
    response = client.post(f'/api/projects/{project}/autofilm/run', json={'mode': 'full'})
    assert response.status_code == 400
    assert 'price' in response.json()['detail']


@pytest.mark.skipif(not shutil.which('ffmpeg') or not shutil.which('ffprobe'), reason='ffmpeg required')
def test_offline_run_makes_a_whole_film(app):
    client, fake = app
    project, state = start(client, length_s=12)
    shots = len(state['plan']['shots'])
    assert client.post(f'/api/projects/{project}/autofilm/run', json={'mode': 'full'}).status_code == 200
    state = wait(client, project, lambda s: s['stage'] in ('done', 'failed', 'paused'), seconds=120)
    assert state['stage'] == 'done', (state.get('error'), state['log'][-3:])
    assert len(state['clips']) == shots
    assert all(c['status'] == 'complete' for c in state['clips'].values())
    sequence = client.get(f'/api/projects/{project}/sequence').json()['sequence']
    assert len(sequence['primary']) == shots
    assert client.get(state['export_url']).status_code == 200
