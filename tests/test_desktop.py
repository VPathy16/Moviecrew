"""The desktop wrapper's logic: everything except the window itself.

Nothing here opens a window. The few tests that need pywebview build menu
objects only and skip when it is not installed.
"""
import json
import os
import socket
import subprocess
import sys
import threading
import time
import urllib.request
from contextlib import asynccontextmanager

import pytest
from fastapi import FastAPI
from fastapi.responses import JSONResponse

from moviecrew import desktop
from moviecrew import desktop_check as check


def health_app(status=200, body=None):
    app = FastAPI()

    @app.get('/api/health')
    def health():
        return JSONResponse(body if body is not None else {'ok': True}, status_code=status)

    @app.get('/hello')
    def hello():
        return {'hello': 'world'}
    return app


def port_closed(port):
    with socket.socket() as sock:
        sock.settimeout(1)
        return sock.connect_ex(('127.0.0.1', port)) != 0


@pytest.fixture
def quiet_main(tmp_path, monkeypatch):
    """Lets `desktop.main` run in a test without touching PATH, logging or this process's children."""
    monkeypatch.setenv('MOVIECREW_PROJECTS_ROOT', str(tmp_path / 'projects'))
    monkeypatch.setenv('PATH', os.environ.get('PATH', ''))
    monkeypatch.setattr(desktop, 'configure_logging', lambda root: tmp_path / 'desktop.log')
    monkeypatch.setattr(desktop, 'stop_children', lambda pids=None: [])


@pytest.fixture
def server():
    started = []

    def make(app):
        s = desktop.PortalServer(app)
        started.append(s)
        return s
    yield make
    for s in started:
        s.stop()
    from moviecrew.portal import film_workflow
    film_workflow.start()  # a stopped portal leaves its stop flag set in this process


# ---- PATH and tools -------------------------------------------------------------------


def test_extend_path_appends_existing_missing_dirs_in_order():
    env = {'PATH': '/usr/bin:/bin'}
    added = desktop.extend_path(env, dirs=('/opt/homebrew/bin', '/nope', '/usr/local/bin'),
                                isdir=lambda d: d != '/nope')
    assert added == ['/opt/homebrew/bin', '/usr/local/bin']
    assert env['PATH'] == os.pathsep.join(['/usr/bin', '/bin', '/opt/homebrew/bin', '/usr/local/bin'])


def test_extend_path_leaves_a_path_that_already_has_them():
    env = {'PATH': '/usr/local/bin:/usr/bin:/opt/homebrew/bin'}
    assert desktop.extend_path(env, dirs=('/opt/homebrew/bin', '/usr/local/bin'), isdir=lambda d: True) == []
    assert env['PATH'] == '/usr/local/bin:/usr/bin:/opt/homebrew/bin'


def test_extend_path_works_without_a_path():
    env = {}
    assert desktop.extend_path(env, dirs=('/opt/homebrew/bin',), isdir=lambda d: True) == ['/opt/homebrew/bin']
    assert env['PATH'] == '/opt/homebrew/bin'


def test_extend_path_finds_a_tool_finder_would_miss(tmp_path):
    import shutil
    tools = tmp_path / 'bin'
    tools.mkdir()
    ffmpeg = tools / 'ffmpeg'
    ffmpeg.write_text('#!/bin/sh\n')
    ffmpeg.chmod(0o755)
    env = {'PATH': str(tmp_path / 'empty')}
    assert shutil.which('ffmpeg', path=env['PATH']) is None
    desktop.extend_path(env, dirs=(str(tools),))
    assert shutil.which('ffmpeg', path=env['PATH']) == str(ffmpeg)


def test_missing_tools_names_what_which_cannot_find():
    found = {'ffprobe': '/x/ffprobe'}
    assert desktop.missing_tools(which=found.get) == ['ffmpeg']
    assert desktop.missing_tools(which=lambda name: '/x/' + name) == []


def test_ffmpeg_page_says_what_is_missing_and_links_to_the_app():
    page = desktop.ffmpeg_page(['ffmpeg', 'ffprobe'], 'http://127.0.0.1:5/')
    assert 'ffmpeg or ffprobe' in page
    assert 'brew install ffmpeg' in page
    assert 'href="http://127.0.0.1:5/"' in page


def test_message_page_escapes_text():
    page = desktop.message_page('<b>Title</b>', ['a < b & c'], link=('http://x/?a=1&b=2', 'Go'))
    assert '<b>Title' not in page and '&lt;b&gt;Title' in page
    assert 'a &lt; b &amp; c' in page
    assert 'href="http://x/?a=1&amp;b=2"' in page


def test_takes_default_to_the_data_folder_unless_configured(tmp_path):
    env = {}
    desktop.default_takes_root(tmp_path / 'projects', env)
    assert env['MOVIECREW_TAKES_ROOT'] == str(tmp_path / 'takes')
    env = {'MOVIECREW_TAKES_ROOT': '/elsewhere'}
    desktop.default_takes_root(tmp_path / 'projects', env)
    assert env['MOVIECREW_TAKES_ROOT'] == '/elsewhere'


# ---- ports and the server -----------------------------------------------------------


def test_bind_free_port_gives_distinct_loopback_ports():
    a, b = desktop.bind_free_port(), desktop.bind_free_port()
    try:
        assert a.getsockname()[0] == '127.0.0.1'
        assert a.getsockname()[1] > 0 and a.getsockname()[1] != b.getsockname()[1]
    finally:
        a.close()
        b.close()


def test_server_starts_answers_and_stops_cleanly(server):
    s = server(health_app())
    s.start()
    assert s.url == f'http://127.0.0.1:{s.port}'
    assert s.wait_healthy(timeout=10) < 10
    with urllib.request.urlopen(s.url + '/hello', timeout=5) as response:
        assert json.loads(response.read()) == {'hello': 'world'}
    assert s.stop() is True
    assert port_closed(s.port)
    assert not desktop.healthy(s.url)


def test_the_real_portal_starts_and_stops(server, tmp_path, monkeypatch):
    monkeypatch.setenv('MOVIECREW_PROJECTS_ROOT', str(tmp_path / 'projects'))
    s = server(desktop.portal_app())
    s.start()
    s.wait_healthy(timeout=20)
    with urllib.request.urlopen(s.url + '/edit', timeout=5) as response:
        assert b'Final edit' in response.read()
    assert s.stop() is True
    assert port_closed(s.port)


def test_wait_healthy_fails_when_health_never_says_ok(server):
    s = server(health_app(status=503, body={'ok': False}))
    s.start()
    started = time.monotonic()
    with pytest.raises(desktop.StartupError, match='did not answer within'):
        s.wait_healthy(timeout=0.6, interval=0.05)
    assert time.monotonic() - started < 5


def test_wait_healthy_fails_fast_when_the_server_dies_starting(server):
    @asynccontextmanager
    async def broken(app):
        raise RuntimeError('no database')
        yield

    s = server(FastAPI(lifespan=broken))
    s.start()
    started = time.monotonic()
    with pytest.raises(desktop.StartupError, match='stopped while it was starting'):
        s.wait_healthy(timeout=20)
    assert time.monotonic() - started < 10


def test_healthy_is_false_for_nothing_listening():
    sock = desktop.bind_free_port()
    port = sock.getsockname()[1]
    sock.close()
    assert desktop.healthy(f'http://127.0.0.1:{port}', timeout=0.5) is False


def test_stop_before_start_is_harmless():
    assert desktop.PortalServer(health_app()).stop() is True


def test_portal_load_failure_is_a_startup_error(monkeypatch):
    monkeypatch.setitem(sys.modules, 'moviecrew.portal.app', None)  # import raises ImportError
    with pytest.raises(desktop.StartupError, match='could not be loaded'):
        desktop.portal_app()


# ---- one copy per data folder -------------------------------------------------------


def test_instance_lock_is_exclusive_until_released(tmp_path):
    first, second = desktop.InstanceLock(tmp_path / 'lock'), desktop.InstanceLock(tmp_path / 'lock')
    assert first.acquire() is True
    assert second.acquire() is False
    assert (tmp_path / 'lock').read_text() == str(os.getpid())
    first.release()
    assert second.acquire() is True
    second.release()


def test_a_crashed_holder_leaves_no_stale_lock(tmp_path):
    path = tmp_path / 'lock'
    holder = subprocess.Popen([sys.executable, '-c', (
        'import sys, time; from moviecrew.desktop import InstanceLock; '
        f'lock = InstanceLock({str(path)!r}); assert lock.acquire(); print("held", flush=True); time.sleep(60)')],
        stdout=subprocess.PIPE, text=True)
    try:
        assert holder.stdout.readline().strip() == 'held'
        assert desktop.InstanceLock(path).acquire() is False
    finally:
        holder.kill()
        holder.wait()
    lock = desktop.InstanceLock(path)
    assert lock.acquire() is True
    lock.release()


def test_second_copy_starts_no_server_and_says_so(tmp_path, monkeypatch, quiet_main):
    held = desktop.InstanceLock(tmp_path / 'projects' / desktop.LOCK_NAME)
    assert held.acquire()
    started = []
    monkeypatch.setattr(desktop.PortalServer, 'start', lambda self: started.append(self))
    out = tmp_path / 'result.json'
    try:
        assert desktop.main(['--self-check', str(out)]) == 2
    finally:
        held.release()
    result = json.loads(out.read_text())
    assert result['ok'] is False
    assert 'already open' in result['problems'][0]
    assert started == []


def test_startup_failure_is_reported_by_the_self_check(tmp_path, monkeypatch, quiet_main):

    def fail():
        raise desktop.StartupError('The MovieCrew server could not be loaded: boom')
    monkeypatch.setattr(desktop, 'portal_app', fail)
    out = tmp_path / 'result.json'
    assert desktop.main(['--self-check', str(out)]) == 2
    assert json.loads(out.read_text()) == {'ok': False, 'problems': ['The MovieCrew server could not be loaded: boom']}
    # The lock was released: another copy may start now.
    lock = desktop.InstanceLock(tmp_path / 'projects' / desktop.LOCK_NAME)
    assert lock.acquire()
    lock.release()


# ---- quitting ---------------------------------------------------------------------------


class FakeThread:
    def __init__(self, name, alive=True):
        self.name, self._alive = name, alive

    def is_alive(self):
        return self._alive


def test_work_in_flight_names_jobs_that_quitting_would_interrupt():
    threads = [FakeThread('MainThread'), FakeThread('Thread-3 (work)'), FakeThread('Thread-4 (_run_plan_job)'),
               FakeThread('Thread-5 (_work)'), FakeThread('Thread-6 (finish)', alive=False)]
    assert desktop.work_in_flight(threads, previz_renders=set()) == [
        'a video job, upload or film export', 'planning a film']
    assert desktop.work_in_flight([FakeThread('Thread-9 (_work)')], previz_renders={'x'}) == ['a Blender previz render']
    assert desktop.work_in_flight([FakeThread('MainThread')], previz_renders=set()) == []


def test_work_in_flight_sees_a_real_film_job_thread():
    from moviecrew.portal import film_workflow
    release = threading.Event()
    original = film_workflow.work
    thread = threading.Thread(target=lambda: release.wait(5))
    thread.name = threading.Thread(target=original).name  # "Thread-N (work)", as launch() names it
    thread.start()
    try:
        assert 'a video job, upload or film export' in desktop.work_in_flight(previz_renders=set())
    finally:
        release.set()
        thread.join()


def test_quit_question_lists_the_work_and_what_happens_to_it():
    text = desktop.quit_question(['planning a film', 'a video job, upload or film export'])
    assert 'planning a film; a video job, upload or film export' in text
    assert 'uncertain' in text and 'Quit anyway?' in text
    assert 'starts again from the beginning' in text and 'never sent twice' in text


def test_health_check_never_goes_through_a_proxy(server, monkeypatch):
    closed = desktop.bind_free_port()
    proxy = f'http://127.0.0.1:{closed.getsockname()[1]}'
    closed.close()
    for name in ('http_proxy', 'HTTP_PROXY', 'all_proxy', 'ALL_PROXY'):
        monkeypatch.setenv(name, proxy)
    for name in ('no_proxy', 'NO_PROXY'):
        monkeypatch.delenv(name, raising=False)
    s = server(health_app())
    s.start()
    assert s.wait_healthy(timeout=10) < 10
    assert desktop.healthy(s.url) is True


class FakeWindow:
    def __init__(self):
        self.confirm_close = False
        self.localization = {'global.quitConfirmation': 'Do you really want to quit?'}


def test_quit_confirmation_only_while_busy(monkeypatch):
    window = FakeWindow()
    monkeypatch.setattr(desktop, 'work_in_flight', lambda: [])
    desktop.ask_before_quitting(window)
    assert window.confirm_close is False
    monkeypatch.setattr(desktop, 'work_in_flight', lambda: ['planning a film'])
    desktop.ask_before_quitting(window)
    assert window.confirm_close is True
    assert 'planning a film' in window.localization['global.quitConfirmation']


def test_child_processes_are_found_and_stopped():
    child = subprocess.Popen(['sleep', '30'])
    try:
        assert child.pid in desktop.child_pids()
        assert desktop.stop_children([child.pid]) == [child.pid]
        assert child.wait(5) != 0
    finally:
        if child.poll() is None:
            child.kill()
            child.wait()


# ---- where things are ----------------------------------------------------------------


@pytest.mark.parametrize('url, film', [
    ('http://h:1/edit?project=abc', 'abc'),
    ('http://h:1/studio?project=a%20b', 'a b'),
    ('http://h:1/#film-1', 'film-1'),
    ('http://h:1/studio#film-2', 'film-2'),
    ('http://h:1/', None),
    ('http://h:1/legacy#section', None),
    ('', None),
])
def test_film_of(url, film):
    assert desktop.film_of(url) == film


def test_menu_urls_keep_the_open_film():
    base = 'http://127.0.0.1:9'
    assert desktop.editor_url(base, base + '/#film-1') == base + '/edit?project=film-1'
    assert desktop.editor_url(base, base + '/') == base + '/edit'
    assert desktop.studio_url(base, base + '/edit?project=a b') == base + '/studio?project=a%20b'
    assert desktop.studio_url(base, base + '/edit') == base + '/studio'


@pytest.mark.parametrize('url, external', [
    ('https://example.com/a', True),
    ('http://127.0.0.1:9000/x', True),
    ('http://127.0.0.1:9/edit', False),
    ('mailto:someone@example.com', True),
    ('javascript:alert(1)', False),
    ('file:///etc/passwd', False),
])
def test_is_external(url, external):
    assert desktop.is_external(url, 'http://127.0.0.1:9') is external


def test_bridge_opens_only_external_links(monkeypatch):
    opened = []
    monkeypatch.setattr(desktop.webbrowser, 'open', lambda url: opened.append(url) or True)
    bridge = desktop.Bridge('http://127.0.0.1:9')
    assert bridge.open_external('http://127.0.0.1:9/edit') is False
    assert bridge.open_external('file:///etc/passwd') is False
    assert bridge.open_external('https://example.com/') is True
    assert opened == ['https://example.com/']


def test_link_script_names_the_server_origin():
    script = desktop.LINK_SCRIPT % '"http://127.0.0.1:9"'
    assert 'const home = "http://127.0.0.1:9";' in script


def test_studio_links_to_the_editor_for_the_open_film():
    from moviecrew.portal.app import _STATIC_DIR
    studio = (_STATIC_DIR / 'studio.html').read_text()
    assert '<a id="open-editor" href="/edit">' in studio
    assert "$('open-editor').href=project?'/edit?project='+encodeURIComponent(project.id):'/edit'" in studio
    # Unsaved work in the studio (the legacy cut, drafts) is saved first, as switching sections does.
    assert ("$('open-editor').addEventListener('click',async e=>{if(e.button||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)"
            "return;e.preventDefault();const href=e.currentTarget.href;if(await saveDraft())location.href=href});") in studio


def test_download_links_ask_to_be_downloaded():
    """Without `download`, a window with no back button would play the file in place of the page."""
    from moviecrew.portal.app import _STATIC_DIR
    assert 'id="export-link" class="export-link" download' in (_STATIC_DIR / 'edit' / 'index.html').read_text()
    assert "link.href=item.video_url+'?download=true';link.download='';" in (_STATIC_DIR / 'studio.html').read_text()
    assert (_STATIC_DIR / 'index.html').read_text().count('download.download = "";') == 2


# ---- imports ----------------------------------------------------------------------------


def test_importing_the_wrapper_does_not_import_pywebview():
    code = ('import sys, moviecrew.desktop, moviecrew.desktop_check; '
            'assert "webview" not in sys.modules, "webview imported"; '
            'assert "moviecrew.portal.app" not in sys.modules, "portal imported"')
    subprocess.run([sys.executable, '-c', code], check=True)


class MenuWindow:
    """Stands in for the pywebview window: records navigations; the page answers the leave check."""

    def __init__(self, page_agrees=True):
        self.loaded, self.url, self.page_agrees, self.asked = [], 'http://127.0.0.1:9/#film-1', page_agrees, 0

    def load_url(self, url):
        self.loaded.append(url)

    def get_current_url(self):
        return self.url

    def evaluate_js(self, script):
        if script == desktop.LEAVE_SCRIPT:
            self.asked += 1
            return self.page_agrees
        self.loaded.append(script)


def menu_actions(window):
    pytest.importorskip('webview')
    from webview.menu import MenuAction
    menu = desktop.app_menu(window, 'http://127.0.0.1:9')[0]
    assert menu.title == 'Go'
    return {item.title: item.function for item in menu.items if isinstance(item, MenuAction)}


class EditorWindow:
    """Stands in for a window showing the film editor (or, with `editor=False`, another page)."""

    def __init__(self, editor=True):
        self.scripts, self.editor = [], editor

    def evaluate_js(self, script):
        self.scripts.append(script)
        return self.editor


def editor_menus(window):
    pytest.importorskip('webview')
    from webview.menu import MenuAction
    menus = {menu.title: menu for menu in desktop.app_menu(window, 'http://127.0.0.1:9')}
    return {title: {item.title: item.function for item in menu.items if isinstance(item, MenuAction)}
            for title, menu in menus.items() if title != 'Go'}


def test_timeline_and_playback_menus_run_the_editor_commands():
    window = EditorWindow()
    menus = editor_menus(window)
    assert set(menus) == {'Timeline', 'Playback'}
    menus['Timeline']['Blade at Playhead (⌘B)']()
    menus['Playback']['Play/Pause (Space)']()
    assert window.scripts == ['window.movieCrew ? window.movieCrew.command("blade") : false',
                              'window.movieCrew ? window.movieCrew.command("toggle") : false']


def test_editor_menu_items_do_nothing_on_other_pages():
    assert desktop.editor_command(EditorWindow(editor=False), 'blade') is False

    class Loading(EditorWindow):
        def evaluate_js(self, script):
            raise RuntimeError('page is loading')
    assert desktop.editor_command(Loading(), 'blade') is False


def test_every_menu_command_is_one_the_editor_handles():
    # The editor registers its handlers as `name: ...` or `name,` in one object in app.js.
    import re
    from pathlib import Path
    app = (Path(desktop.__file__).parent / 'portal' / 'static' / 'edit' / 'app.js').read_text()
    handlers = app[app.index('const handlers = {'):app.index('installKeys(document, handlers)')]
    names = set(re.findall(r'^\s{4}(\w+)(?::|,)', handlers, re.M))
    for _title, command in [e for e in desktop.TIMELINE_MENU + desktop.PLAYBACK_MENU if e]:
        assert command in names, command


def test_menu_reaches_every_screen():
    window = MenuWindow()
    actions = menu_actions(window)
    for title in ('Films', 'Studio for this film', 'Final edit', 'Legacy portal', 'Back', 'Reload'):
        actions[title]()
    assert window.loaded == ['http://127.0.0.1:9/', 'http://127.0.0.1:9/studio?project=film-1',
                             'http://127.0.0.1:9/edit?project=film-1', 'http://127.0.0.1:9/legacy',
                             'history.back()', 'location.reload()']
    assert window.asked == 6


def test_menu_stays_when_the_page_has_unsaved_changes_and_the_user_says_stay():
    window = MenuWindow(page_agrees=False)
    actions = menu_actions(window)
    for title in ('Films', 'Studio for this film', 'Final edit', 'Legacy portal', 'Back', 'Reload'):
        actions[title]()
    assert window.loaded == [] and window.asked == 6


def test_a_page_that_cannot_answer_does_not_block_the_menu():
    class Broken(MenuWindow):
        def evaluate_js(self, script):
            raise RuntimeError('page is loading')
    window = Broken()
    menu_actions(window)['Films']()
    assert window.loaded == ['http://127.0.0.1:9/']


def test_leave_script_asks_the_pages_own_guards_then_the_user():
    script = desktop.LEAVE_SCRIPT
    assert "new Event('beforeunload', {cancelable: true})" in script
    assert 'event.defaultPrevented' in script and 'confirm(' in script


# ---- the self-check's arithmetic ---------------------------------------------------------


def test_timecode_frame_and_cuts():
    assert check.timecode_frame('00:00:02:05', 24) == 53
    assert check.timecode_frame('01:00:00:00', 24) == 86400
    assert check.timecode_base({'num': 30000, 'den': 1001}) == 30
    sequence = {'primary': [
        {'active': 0, 'takes': [{'source_in': 12, 'source_out': 84}]},
        {'active': 1, 'takes': [{'source_in': 0, 'source_out': 10}, {'source_in': 24, 'source_out': 120}]},
        {'takes': [{'source_in': 0, 'source_out': 72}]},
    ]}
    assert check.cut_frames(sequence) == [72, 168]


def tc(frame):
    return f'00:00:{frame // 24:02d}:{frame % 24:02d}'


def sample(t, visible=(True, False), paused=(False, True), muted=(False, True)):
    return {'t': t, 'tc': '', 'mode': 'Playing', 'videos': [
        {'current_time': t / 1000, 'paused': paused[i], 'muted': muted[i], 'volume': 1 if not muted[i] else 0,
         'visible': visible[i], 'ready_state': 4, 'rate': 1} for i in range(2)]}


def test_summarize_playback_measures_rate_and_finds_the_stall_at_a_cut():
    # 24 fps for 3 s, except one 250 ms hold at the cut on frame 48.
    changes, t = [], 1000.0
    for frame in range(1, 73):
        t += 250 if frame == 48 else 1000 / 24
        changes.append([t, tc(frame)])
    probe = {'key_at': 1000.0, 'changes': changes, 'samples': [sample(1000 + 100 * i) for i in range(31)],
             'frames': [[[0, 0, 0]] * 72, []], 'quality_start': [{'total': 0, 'dropped': 0}, None],
             'quality_end': [{'total': 72, 'dropped': 1}, None]}
    summary = check.summarize_playback(probe, {'num': 24, 'den': 1}, [48, 120])
    assert summary['started'] is True
    assert summary['frames_advanced'] == 71
    assert summary['playhead_fps'] == pytest.approx(71 / ((changes[-1][0] - changes[0][0]) / 1000), abs=0.01)
    assert summary['cuts_crossed'] == [48]
    assert summary['cut_gaps_ms'] == {'48': 250.0}
    assert [g['at_cut'] for g in summary['gaps_over_2_5_frames']] == [48]
    assert summary['start_latency_ms'] == pytest.approx(1000 / 24, abs=0.1)
    assert summary['players'][0]['decoded_frames'] == 72 and summary['players'][0]['dropped_frames'] == 1
    assert summary['players'][0]['current_time_moved'] is True
    assert summary['audio']['visible_player_unmuted_and_playing'] == 31


def test_summarize_playback_reports_no_start():
    probe = {'key_at': 0, 'changes': [], 'samples': [], 'frames': [[], []],
             'quality_start': None, 'quality_end': None}
    assert check.summarize_playback(probe, {'num': 24, 'den': 1}, [])['started'] is False
