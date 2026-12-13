"""Stopping the server never records interrupted work as failed.

Work cut off by a stop (the desktop window closing, Ctrl+C on
`python -m moviecrew.portal`) stays in its last stored state, which
`recover()` restarts or resumes on the next start; no child process starts
once the stop has begun.
"""
import importlib
import json
import os
import shutil
import signal
import sqlite3
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from moviecrew import desktop, projects
from moviecrew.crew import MovieCrew
from moviecrew.image import MockImageProvider
from moviecrew.mock import MockLLMClient
from moviecrew.portal import film_workflow as flow
from moviecrew.render import FakeRenderClient
from moviecrew.studio import Stage, StudioSession

portal = importlib.import_module('moviecrew.portal.app')
REPO = Path(__file__).resolve().parents[1]
needs_ffmpeg = pytest.mark.skipif(not shutil.which('ffmpeg') or not shutil.which('ffprobe'),
                                  reason='ffmpeg and ffprobe are needed')


@pytest.fixture(autouse=True)
def running_again():
    yield
    getattr(flow, 'start', lambda: None)()  # a stopped server leaves the flag set in this process


# ---- run_child ---------------------------------------------------------------------------


def test_run_child_behaves_like_subprocess_run():
    done = flow.run_child([sys.executable, '-c', 'print("hi")'], capture_output=True, text=True)
    assert (done.returncode, done.stdout) == (0, 'hi\n')
    with pytest.raises(subprocess.CalledProcessError):
        flow.run_child([sys.executable, '-c', 'raise SystemExit(3)'], check=True)
    with pytest.raises(subprocess.TimeoutExpired) as caught:
        flow.run_child([sys.executable, '-c', 'import time; print("started", flush=True); time.sleep(30)'],
                       capture_output=True, text=True, timeout=1)
    assert 'started' in caught.value.output


def test_nothing_starts_once_the_server_is_stopping():
    flow.stop()
    with pytest.raises(flow.Stopping):
        flow.run_child([sys.executable, '-c', 'raise SystemExit(0)'])


def test_a_child_killed_during_the_stop_is_not_bad_input():
    child_started = threading.Event()
    outcome = {}

    def run():
        try:
            outcome['result'] = flow.run_child([sys.executable, '-c', 'import time; print(1, flush=True); time.sleep(30)'],
                                               stdout=subprocess.PIPE)
        except Exception as exc:
            outcome['error'] = exc
    worker = threading.Thread(target=run)
    worker.start()
    deadline = time.monotonic() + 10
    while not desktop.child_pids() and time.monotonic() < deadline:
        time.sleep(0.02)
    child_started.set()
    [pid] = desktop.child_pids()
    flow.stop()
    os.kill(pid, signal.SIGTERM)
    worker.join(10)
    assert isinstance(outcome.get('error'), flow.Stopping)


def test_a_child_killed_without_a_stop_is_reported_as_before(monkeypatch):
    monkeypatch.setattr(flow, 'STOP_GRACE_S', 0.1)
    process = flow.run_child([sys.executable, '-c', 'import os, signal; os.kill(os.getpid(), signal.SIGTERM)'])
    assert process.returncode == -signal.SIGTERM


# ---- jobs in this process ----------------------------------------------------------------


@pytest.fixture
def films(tmp_path, monkeypatch):
    monkeypatch.setenv('MOVIECREW_PROJECTS_ROOT', str(tmp_path / 'db'))
    fake = FakeRenderClient()
    monkeypatch.setattr(portal, '_render_client', lambda: (fake, None))
    s = StudioSession('film-a', Stage.SHOT_DEFS, MovieCrew(MockLLMClient()).make('A keeper.'), str(tmp_path / 'film-a'),
                      MockImageProvider(), backend='mock')
    s.produce()
    projects.save(s)
    portal._sessions['film-a'] = s
    flow.init()
    yield TestClient(portal.app), fake, s
    portal._sessions.pop('film-a', None)


class Provider:
    name = 'test-provider'

    def __init__(self, on_poll=None, on_submit=None):
        self.on_poll, self.on_submit = on_poll, on_submit

    def poll(self, job_id):
        return self.on_poll()

    def submit(self, spec, model=None):
        return self.on_submit()


def cut_off(error):
    def act():
        flow.stop()
        raise error
    return act


def test_a_job_being_polled_stays_running_for_recover(films, monkeypatch):
    provider = Provider(on_poll=cut_off(OSError('connection reset by the stop')))
    monkeypatch.setattr(portal, '_render_client', lambda: (provider, None))
    item = {'id': str(uuid.uuid4()), 'project': 'film-a', 'kind': 'video', 'status': 'running',
            'backend': 'test-provider', 'provider_id': 'paid-job', 'model': 'test'}
    flow.put(item)
    flow.work('film-a', item['id'])
    assert flow.get('film-a', item['id'])['status'] == 'running'
    flow.start()
    relaunched = []
    monkeypatch.setattr(flow, 'launch', lambda project, item_id: relaunched.append(item_id))
    flow.recover()
    assert relaunched == [item['id']]  # resumes polling the same paid job, never resubmits


def test_a_job_being_submitted_is_never_failed(films, monkeypatch):
    provider = Provider(on_submit=cut_off(RuntimeError('cut off mid-request')))
    monkeypatch.setattr(portal, '_render_client', lambda: (provider, None))
    item = {'id': str(uuid.uuid4()), 'project': 'film-a', 'kind': 'video', 'status': 'queued',
            'backend': 'test-provider', 'model': 'test', 'reference_mode': 'text',
            'spec': {'shot_id': 'sc1-sh1', 'prompt': 'Gentle motion', 'duration_s': 1}}
    flow.put(item)
    flow.work('film-a', item['id'])
    assert flow.get('film-a', item['id'])['status'] == 'submitting'
    flow.start()
    flow.recover()
    assert flow.get('film-a', item['id'])['status'] == 'uncertain'  # may have been billed: ask, never repeat


def test_a_previz_cut_off_ends_as_a_restart_leaves_it(films, monkeypatch):
    from moviecrew.portal import previz as pv
    from moviecrew.previz import PrevizError
    item = {'id': str(uuid.uuid4()), 'project': 'film-a', 'kind': 'video', 'status': 'queued',
            'backend': flow.PREVIZ_BACKEND, 'previz': {}}
    flow.put(item)
    pv._rendering.add(item['id'])

    def blender(*args, **kwargs):
        flow.stop()
        raise PrevizError('Blender could not render this previz.')
    monkeypatch.setattr(pv, 'render_previz', blender)
    pv._work('film-a', item['id'], None, 640, 360, '/fake/blender')
    stored = flow.get('film-a', item['id'])
    assert (stored['status'], stored['error']) == ('failed', flow.PREVIZ_INTERRUPTED)


# ---- end to end ----------------------------------------------------------------------------


def seed_demo(tmp_path):
    env = {k: v for k, v in os.environ.items() if k not in ('OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY', 'FAL_KEY')}
    env.update(MOVIECREW_PROJECTS_ROOT=str(tmp_path / 'projects'), MOVIECREW_SETTINGS_PATH=str(tmp_path / 'settings.json'))
    subprocess.run([sys.executable, str(REPO / 'scripts' / 'seed_editor_demo.py')], env=env, check=True,
                   capture_output=True)
    return env


def slow_ffmpeg(tmp_path):
    """A folder whose `ffmpeg` waits a second before becoming the real one, so a stop lands mid-render."""
    shim = tmp_path / 'slow-bin'
    shim.mkdir()
    (shim / 'ffmpeg').write_text(f'#!/bin/sh\nsleep 1\nexec {shutil.which("ffmpeg")} "$@"\n')
    (shim / 'ffmpeg').chmod(0o755)
    return shim


def stored_item(root, item_id):
    with sqlite3.connect(Path(root) / 'library.sqlite3') as conn:
        return json.loads(conn.execute('SELECT payload FROM film_items WHERE id=?', (item_id,)).fetchone()[0])


def wait_for(test, timeout, interval=0.05):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = test()
        if value:
            return value
        time.sleep(interval)
    return test()


@needs_ffmpeg
def test_closing_the_app_mid_export_leaves_it_for_recover(tmp_path, monkeypatch):
    """The desktop shutdown, as `desktop.main` runs it, on a real server thread with real ffmpeg."""
    env = seed_demo(tmp_path)
    monkeypatch.setenv('MOVIECREW_PROJECTS_ROOT', env['MOVIECREW_PROJECTS_ROOT'])
    real_path = os.environ['PATH']
    monkeypatch.setenv('PATH', f'{slow_ffmpeg(tmp_path)}{os.pathsep}{real_path}')
    portal._sessions.pop('editor-demo', None)
    before = set(desktop.child_pids())
    server = desktop.PortalServer(desktop.portal_app())
    server.start()
    try:
        server.wait_healthy(timeout=20)
        request = desktop.urllib.request.Request(server.url + '/api/projects/editor-demo/exports', method='POST')
        with desktop._DIRECT.open(request, timeout=10) as response:
            export = json.loads(response.read())['id']
        children = wait_for(lambda: sorted(set(desktop.child_pids()) - before), 20)
        assert children, 'the export never started a child process'
    finally:
        server.stop()  # the lifespan announces the stop
    desktop.stop_children(children)
    assert wait_for(lambda: export not in flow._active, 20)
    time.sleep(0.3)
    assert set(desktop.child_pids()) - before == set(), 'a child process was started after the stop'
    assert stored_item(env['MOVIECREW_PROJECTS_ROOT'], export)['status'] in ('queued', 'running')

    # The next start finishes it.
    monkeypatch.setenv('PATH', real_path)
    flow.start()
    flow.recover()
    done = wait_for(lambda: stored_item(env['MOVIECREW_PROJECTS_ROOT'], export)['status'] in ('complete', 'failed'), 120, 0.2)
    item = stored_item(env['MOVIECREW_PROJECTS_ROOT'], export)
    assert done and item['status'] == 'complete', item.get('error')
    assert flow.probe(item['path'])[0] > 9


@needs_ffmpeg
def test_ctrl_c_on_the_portal_mid_export_leaves_it_for_recover(tmp_path):
    """`python -m moviecrew.portal` in a terminal: Ctrl+C reaches the server and its ffmpeg at once."""
    env = seed_demo(tmp_path)
    env['PATH'] = f'{slow_ffmpeg(tmp_path)}{os.pathsep}{env["PATH"]}'
    sock = desktop.bind_free_port()
    env['PORT'] = str(sock.getsockname()[1])
    sock.close()
    server = subprocess.Popen([sys.executable, '-m', 'moviecrew.portal'], cwd=str(REPO), env=env,
                              start_new_session=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    base = f'http://127.0.0.1:{env["PORT"]}'
    try:
        assert wait_for(lambda: desktop.healthy(base), 20)
        request = desktop.urllib.request.Request(base + '/api/projects/editor-demo/exports', method='POST')
        with desktop._DIRECT.open(request, timeout=10) as response:
            export = json.loads(response.read())['id']
        assert wait_for(lambda: desktop.child_pids(server.pid), 20)
        os.killpg(server.pid, signal.SIGINT)  # what a terminal sends its foreground process group
        server.wait(30)
    finally:
        if server.poll() is None:
            os.killpg(server.pid, signal.SIGKILL)
            server.wait()
    assert stored_item(env['MOVIECREW_PROJECTS_ROOT'], export)['status'] in ('queued', 'running')
