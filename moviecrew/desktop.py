"""`python -m moviecrew.desktop` — MovieCrew in its own window.

Starts the portal on a free loopback port inside this process, waits until
`/api/health` answers, and shows it in a native window (pywebview, which is
WKWebView on macOS). Closing the window stops the server.

Everything above `run_window` is plain logic: it imports and runs without
pywebview or a display, which is how the tests use it. `webview` is only
imported once a window is actually about to open.

One data folder, one server: the first copy holds a lock file in the
projects folder for as long as it runs. A second copy started against the
same folder starts no server; it says the app is already open and exits.

    python -m moviecrew.desktop
    python -m moviecrew.desktop --self-check result.json
"""
from __future__ import annotations

import argparse
import html
import json
import logging
import os
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
import webbrowser
from pathlib import Path

log = logging.getLogger(__name__)

TITLE = 'MovieCrew'
HOST = '127.0.0.1'
HEALTH_TIMEOUT_S = 30
STOP_TIMEOUT_S = 10
LOCK_NAME = '.desktop.lock'
LOG_NAME = 'desktop.log'
TAKES_ROOT_ENV = 'MOVIECREW_TAKES_ROOT'

# An app opened from Finder gets launchd's PATH (/usr/bin:/bin:/usr/sbin:/sbin),
# not the shell's, so ffmpeg from Homebrew (Apple silicon, then Intel) or
# MacPorts would not be found.
TOOL_DIRS = ('/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin')
REQUIRED_TOOLS = ('ffmpeg', 'ffprobe')

# Background threads whose loss on quit is worth a question, by target name
# (threads are named "Thread-N (target)"). Editing proxies are left out on
# purpose: they are rebuilt on demand and cost nothing to lose.
WORK_THREADS = {
    'work': 'a video job, upload or film export',
    '_run_plan_job': 'planning a film',
    'regenerate_job': 'rewriting the director\'s proposal',
    'finish': 'creating shots from the approved cast and world',
}


class StartupError(RuntimeError):
    """The server could not be started; the message is meant for the user."""


# ---- environment ------------------------------------------------------------------


def extend_path(environ=os.environ, dirs=TOOL_DIRS, isdir=os.path.isdir) -> list[str]:
    """Append each existing tool directory missing from PATH; return the ones added.

    Appended, not prepended: a PATH the user did set keeps its order.
    """
    current = [part for part in environ.get('PATH', '').split(os.pathsep) if part]
    added = [d for d in dirs if d not in current and isdir(d)]
    if added:
        environ['PATH'] = os.pathsep.join(current + added)
    return added


def missing_tools(which=shutil.which, tools=REQUIRED_TOOLS) -> list[str]:
    return [tool for tool in tools if not which(tool)]


def data_root() -> Path:
    from . import projects
    return projects.root()


def default_takes_root(root: Path, environ=os.environ) -> None:
    """Point the takes folder next to the projects folder unless it is configured.

    The portal's default is `./takes`, relative to the working directory, and
    an app opened from Finder runs in `/`.
    """
    if not environ.get(TAKES_ROOT_ENV):
        environ[TAKES_ROOT_ENV] = str(root.parent / 'takes')


def configure_logging(root: Path) -> Path:
    path = root.parent / LOG_NAME
    handlers = [logging.FileHandler(path, mode='w', encoding='utf-8')]
    if sys.stderr is not None:
        handlers.append(logging.StreamHandler())
    logging.basicConfig(level=logging.INFO, handlers=handlers,
                        format='%(asctime)s %(levelname)s %(name)s: %(message)s', force=True)
    return path


# ---- one copy per data folder ------------------------------------------------------


class InstanceLock:
    """An exclusive lock on a file, held while this process runs.

    The operating system drops the lock when the process ends, however it
    ends, so a crash never leaves a stale lock behind.
    """

    def __init__(self, path):
        self.path = Path(path)
        self._file = None

    def acquire(self) -> bool:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        handle = open(self.path, 'a+')
        try:
            _lock(handle)
        except OSError:
            handle.close()
            return False
        handle.seek(0)
        handle.truncate()
        handle.write(str(os.getpid()))
        handle.flush()
        self._file = handle
        return True

    def release(self) -> None:
        if self._file is not None:
            _unlock(self._file)
            self._file.close()
            self._file = None


if os.name == 'nt':
    import msvcrt

    def _lock(handle):
        handle.seek(0)
        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)

    def _unlock(handle):
        handle.seek(0)
        msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
else:
    import fcntl

    def _lock(handle):
        fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)

    def _unlock(handle):
        fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


# ---- the server --------------------------------------------------------------------


def bind_free_port(host=HOST) -> socket.socket:
    """A listening-ready socket on a port the OS picked, so no other process can take it first."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind((host, 0))
    return sock


def portal_app():
    try:
        from .portal.app import app
    except Exception as exc:
        log.exception('could not load the portal')
        raise StartupError(f'The MovieCrew server could not be loaded: {exc}') from exc
    return app


class PortalServer:
    """uvicorn on a background thread of this process."""

    def __init__(self, app, host=HOST):
        self.app = app
        self.host = host
        self.port = None
        self._server = None
        self._thread = None

    @property
    def url(self) -> str:
        return f'http://{self.host}:{self.port}'

    def start(self) -> None:
        import uvicorn
        sock = bind_free_port(self.host)
        self.port = sock.getsockname()[1]
        config = uvicorn.Config(self.app, host=self.host, port=self.port, log_level='warning',
                                log_config=None, lifespan='on', timeout_graceful_shutdown=3)
        self._server = uvicorn.Server(config)
        self._thread = threading.Thread(target=self._serve, args=(sock,), name='portal-server', daemon=True)
        self._thread.start()

    def _serve(self, sock):
        try:
            self._server.run(sockets=[sock])
        except SystemExit:  # uvicorn's way of saying startup failed; wait_healthy reports it
            log.error('the server failed to start')
        finally:
            sock.close()

    def wait_healthy(self, timeout=HEALTH_TIMEOUT_S, interval=0.1) -> float:
        """Seconds until `/api/health` answered ok; StartupError if it never does."""
        started = time.monotonic()
        while time.monotonic() - started < timeout:
            if not self._thread.is_alive():
                raise StartupError('The MovieCrew server stopped while it was starting.')
            if healthy(self.url):
                return time.monotonic() - started
            time.sleep(interval)
        raise StartupError(f'The MovieCrew server did not answer within {timeout:g} seconds.')

    def stop(self, timeout=STOP_TIMEOUT_S) -> bool:
        """Ask uvicorn to finish and wait for it; True if the thread ended."""
        if self._thread is None:
            return True
        self._server.should_exit = True
        self._thread.join(timeout)
        return not self._thread.is_alive()


# Never through a proxy: http_proxy or a system proxy without a loopback
# exception would send the request for this process's own port elsewhere.
_DIRECT = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def healthy(base_url, timeout=2) -> bool:
    try:
        with _DIRECT.open(base_url + '/api/health', timeout=timeout) as response:
            return response.status == 200 and json.loads(response.read()).get('ok') is True
    except (OSError, ValueError, AttributeError):
        return False


def child_pids(pid=None) -> list[int]:
    """Direct children of this process (ffmpeg, Blender), where `pgrep` exists."""
    try:
        result = subprocess.run(['pgrep', '-P', str(pid or os.getpid())], capture_output=True,
                                text=True, timeout=5)
    except (OSError, subprocess.SubprocessError):
        return []
    return [int(line) for line in result.stdout.split() if line.isdigit()]


def stop_children(pids=None) -> list[int]:
    """Ask ffmpeg and Blender runs this process started to stop.

    Without this they outlive the app and keep writing files that the next
    launch's recovery redoes from the start.
    """
    stopped = []
    for pid in child_pids() if pids is None else pids:
        try:
            os.kill(pid, signal.SIGTERM)
            stopped.append(pid)
        except OSError:
            pass
    return stopped


def work_in_flight(threads=None, previz_renders=None) -> list[str]:
    """What is still running that quitting would interrupt, as plain phrases."""
    if previz_renders is None:
        from .portal.previz import _rendering as previz_renders
    names = [t.name for t in (threading.enumerate() if threads is None else threads) if t.is_alive()]
    found = [label for target, label in WORK_THREADS.items()
             if any(name.endswith(f'({target})') for name in names)]
    if previz_renders:
        found.append('a Blender previz render')
    return found


def quit_question(work: list[str]) -> str:
    return ('MovieCrew is still busy with ' + '; '.join(work) + '.\n\n'
            'Quitting stops it now. An export, upload or offline demo clip starts again from the '
            'beginning the next time you open MovieCrew. A video or enhancement job a provider has '
            'already accepted is checked again then, never sent twice; one that was still being sent '
            'is marked uncertain, so check the provider before asking again. Planning and creating '
            'shots are not resumed. A previz render is marked as stopped; request it again.'
            '\n\nQuit anyway?')


# ---- where things are --------------------------------------------------------------


def film_of(url: str):
    """The film a page shows: `?project=` on any page, or `#id` on the studio."""
    parts = urllib.parse.urlsplit(url or '')
    project = urllib.parse.parse_qs(parts.query).get('project', [''])[0]
    if not project and parts.path in ('', '/', '/studio') and parts.fragment:
        project = urllib.parse.unquote(parts.fragment)
    return project or None


def editor_url(base: str, current: str) -> str:
    project = film_of(current)
    return base + '/edit' + (f'?project={urllib.parse.quote(project)}' if project else '')


def studio_url(base: str, current: str) -> str:
    project = film_of(current)
    return base + '/studio' + (f'?project={urllib.parse.quote(project)}' if project else '')


def is_external(url: str, base: str) -> bool:
    """True for a web or mail link that leaves this app's own server."""
    parts = urllib.parse.urlsplit(url)
    if parts.scheme == 'mailto':
        return True
    if parts.scheme not in ('http', 'https'):
        return False
    return f'{parts.scheme}://{parts.netloc}' != base


# Opens links that leave the app in the system browser. The window has no
# address bar or back button, so another site loaded in it would strand the user.
LINK_SCRIPT = """
(() => {
  if (window.__moviecrewLinks) return;
  window.__moviecrewLinks = true;
  const home = %s;
  document.addEventListener('click', (event) => {
    const link = event.target.closest ? event.target.closest('a[href]') : null;
    if (!link || event.defaultPrevented || event.button !== 0) return;
    const url = new URL(link.href, location.href);
    const leaves = url.protocol === 'mailto:' || (/^https?:$/.test(url.protocol) && url.origin !== home);
    if (!leaves) return;
    event.preventDefault();
    window.pywebview.api.open_external(url.href);
  }, true);
})();
"""


class Bridge:
    """What pages in the window may ask of the app (`window.pywebview.api`)."""

    def __init__(self, base: str):
        self._base = base

    def open_external(self, url: str) -> bool:
        if not is_external(str(url), self._base):
            return False
        return webbrowser.open(str(url))


def message_page(title: str, paragraphs, link=None) -> str:
    """A plain page for a window that cannot show MovieCrew itself."""
    body = ''.join(f'<p>{html.escape(p)}</p>' for p in paragraphs)
    if link:
        href, text = link
        body += f'<p><a href="{html.escape(href)}">{html.escape(text)}</a></p>'
    return ('<!doctype html><html><head><meta charset="utf-8"><title>MovieCrew</title><style>'
            'body{font:15px/1.5 -apple-system,system-ui,sans-serif;background:#17191d;color:#e8e6e3;'
            'margin:0;padding:48px 56px;max-width:640px}h1{font-size:22px;font-weight:600}'
            'a{color:#F27656}code{font:13px ui-monospace,monospace;background:#26292f;padding:2px 5px;border-radius:4px}'
            f'</style></head><body><h1>{html.escape(title)}</h1>{body}</body></html>')


def ffmpeg_page(missing: list[str], studio: str) -> str:
    return message_page(
        'FFmpeg is not installed',
        [f'MovieCrew could not find {" or ".join(missing)} on this Mac. They turn uploaded clips '
         'into editable video, prepare clips for the editor and export the finished film.',
         'Install FFmpeg, for example with Homebrew: open Terminal and run "brew install ffmpeg". '
         'Then quit MovieCrew and open it again.',
         'Looked in: ' + os.environ.get('PATH', '') + '.'],
        link=(studio, 'Open MovieCrew anyway (uploads, editing and export will not work)'),
    )


# ---- the window --------------------------------------------------------------------


def show_message(title: str, paragraphs) -> None:
    import webview
    webview.create_window(TITLE, html=message_page(title, paragraphs), width=640, height=360,
                          background_color='#17191d')
    webview.start()


# Asks the page's own beforeunload guards (the studio keeps unsaved-change
# flags behind one) whether leaving now loses something, and if so asks the
# user. A browser does this itself on navigation; the window does not.
LEAVE_SCRIPT = """
(() => {
  const event = new Event('beforeunload', {cancelable: true});
  window.dispatchEvent(event);
  return !event.defaultPrevented || confirm('This page has changes that are not saved yet. Leave anyway?');
})()
"""


def may_leave(window) -> bool:
    try:
        return window.evaluate_js(LEAVE_SCRIPT) is not False
    except Exception:  # a page that cannot answer has nothing to lose
        return True


def app_menu(window, base: str):
    from webview.menu import Menu, MenuAction, MenuSeparator

    def leaving(target):
        """A menu action that navigates to `target()` once the page agrees to be left."""
        def action():
            if may_leave(window):
                target()
        return action

    def load(url_of):
        return leaving(lambda: window.load_url(url_of(window.get_current_url() or '')))

    def editor(name):
        return lambda: editor_command(window, name)

    def section(entries):
        return [MenuSeparator() if entry is None else MenuAction(entry[0], editor(entry[1])) for entry in entries]

    return [
        Menu('Go', [
            MenuAction('Films', load(lambda _: base + '/')),
            MenuAction('Studio for this film', load(lambda current: studio_url(base, current))),
            MenuAction('Final edit', load(lambda current: editor_url(base, current))),
            MenuSeparator(),
            MenuAction('Legacy portal', load(lambda _: base + '/legacy')),
            MenuSeparator(),
            MenuAction('Back', leaving(lambda: window.evaluate_js('history.back()'))),
            MenuAction('Reload', leaving(lambda: window.evaluate_js('location.reload()'))),
        ]),
        Menu('Timeline', section(TIMELINE_MENU)),
        Menu('Playback', section(PLAYBACK_MENU)),
    ]


# The film editor's commands in the Timeline and Playback menus: (title,
# command). Each runs `window.movieCrew.command(name)` in the page, the same
# handler as the editor's keyboard shortcut, which the title names so the
# menu teaches the key. On any other page the items do nothing. `None` is a
# separator.
TIMELINE_MENU = [
    ('Connect Sound at Playhead (Q)', 'connect'),
    ('Insert Video at Playhead (W)', 'insert'),
    ('Append Video to Storyline (E)', 'append'),
    None,
    ('Blade at Playhead (⌘B)', 'blade'),
    ('Delete Selected Clip (⌫)', 'deleteClip'),
    ('Next Take (Y)', 'cycleTake'),
    None,
    ('Undo Edit (⌘Z)', 'undo'),
    ('Redo Edit (⇧⌘Z)', 'redo'),
    None,
    ('Zoom In (⌘=)', 'zoomIn'),
    ('Zoom Out (⌘−)', 'zoomOut'),
    ('Zoom to Fit (⇧Z)', 'zoomFit'),
    None,
    ('Skimming On/Off (S)', 'toggleSkim'),
    ('Snapping On/Off (N)', 'toggleSnap'),
    ('Search Media (⌘F)', 'search'),
    ('Keyboard Shortcuts (?)', 'help'),
]

PLAYBACK_MENU = [
    ('Play/Pause (Space)', 'toggle'),
    ('Play Backwards (J)', 'shuttleBack'),
    ('Stop (K)', 'shuttleStop'),
    ('Play Forwards (L)', 'shuttleForward'),
    None,
    ('Previous Frame (←)', 'stepBack'),
    ('Next Frame (→)', 'stepForward'),
    ('Previous Cut (↑)', 'previousCut'),
    ('Next Cut (↓)', 'nextCut'),
    None,
    ('Go to Start (Home)', 'home'),
    ('Go to End (End)', 'end'),
]


def editor_command(window, name: str) -> bool:
    """Run one film-editor command in the page; False when the page is not the editor."""
    script = f'window.movieCrew ? window.movieCrew.command({json.dumps(name)}) : false'
    try:
        return window.evaluate_js(script) is True
    except Exception:  # a page that is loading, or not the editor, has nothing to run
        return False


def ask_before_quitting(window) -> None:
    """Turn pywebview's quit confirmation on only while there is work to lose."""
    work = work_in_flight()
    window.confirm_close = bool(work)
    if work:
        window.localization['global.quitConfirmation'] = quit_question(work)


def on_app_quit(callback) -> None:
    """Run `callback` when macOS quits the app (Cmd+Q), which ends the process without returning."""
    if sys.platform != 'darwin':
        return
    from AppKit import NSApplicationWillTerminateNotification
    from Foundation import NSNotificationCenter
    NSNotificationCenter.defaultCenter().addObserverForName_object_queue_usingBlock_(
        NSApplicationWillTerminateNotification, None, None, lambda _note: callback())


def create_main_window(server: PortalServer, missing: list[str], content=None):
    import webview
    webview.settings['ALLOW_DOWNLOADS'] = True
    studio = server.url + '/'
    if content is None:
        content = {'html': ffmpeg_page(missing, studio)} if missing else {'url': studio}
    window = webview.create_window(TITLE, js_api=Bridge(server.url), width=1440, height=900,
                                   min_size=(960, 600), text_select=True, background_color='#17191d',
                                   **content)
    script = LINK_SCRIPT % ('"' + server.url + '"')
    window.events.loaded += lambda: window.evaluate_js(script)
    window.events.closing += ask_before_quitting
    return window


def run_window(server: PortalServer, missing: list[str], shutdown) -> None:
    import webview
    window = create_main_window(server, missing)
    on_app_quit(shutdown)
    webview.start(menu=app_menu(window, server.url))


# ---- entry point ------------------------------------------------------------------


def parse_args(argv=None):
    parser = argparse.ArgumentParser(prog='moviecrew.desktop', description='MovieCrew in its own window.')
    parser.add_argument('--self-check', metavar='OUTPUT.json',
                        help='open the window, check the studio and the editor, write the result '
                             'as JSON and quit (exit code 0 only if every check passed)')
    parser.add_argument('--playback-seconds', type=float, default=4.0,
                        help='how long the self-check records playback of the demo film')
    return parser.parse_args(argv)


def already_running_text(root: Path) -> str:
    return (f'MovieCrew is already open with the data folder {root}. '
            'Switch to its window, or quit it before opening MovieCrew again.')


def main(argv=None) -> int:
    args = parse_args(argv)
    if sys.stdout is None:  # a windowed app may start without standard streams
        sys.stdout = open(os.devnull, 'w')
    if sys.stderr is None:
        sys.stderr = open(os.devnull, 'w')
    added = extend_path()
    root = data_root()
    lock = InstanceLock(root / LOCK_NAME)
    if not lock.acquire():
        text = already_running_text(root)
        print(text, file=sys.stderr)
        if args.self_check:
            from .desktop_check import write_result
            write_result(args.self_check, {'ok': False, 'problems': [text]})
            return 2
        show_message('MovieCrew is already open', [text])
        return 0

    log_path = configure_logging(root)
    log.info('data folder %s; PATH additions %s', root, added)
    server = None
    stopped = threading.Event()

    def shutdown():
        if stopped.is_set():
            return
        stopped.set()
        if server:
            from .portal import film_workflow
            film_workflow.stop()  # before the children are stopped, so their jobs are not recorded as failed
        clean = server.stop() if server else True
        children = stop_children()
        log.info('server stopped cleanly: %s; stopped child processes: %s', clean, children)
        lock.release()

    try:
        try:
            app = portal_app()  # applies saved settings, so the takes default comes after
            default_takes_root(root)
            server = PortalServer(app)
            server.start()
            health_s = server.wait_healthy()
        except StartupError as exc:
            log.error('%s', exc)
            if args.self_check:
                from .desktop_check import write_result
                write_result(args.self_check, {'ok': False, 'problems': [str(exc)]})
                return 2
            show_message('MovieCrew could not start', [str(exc), f'Details are in {log_path}.'])
            return 1
        missing = missing_tools()
        log.info('server ready at %s after %.2fs; missing tools: %s', server.url, health_s, missing)
        if args.self_check:
            from .desktop_check import run_self_check
            return run_self_check(server, args.self_check, missing=missing, path_added=added,
                                  health_s=health_s, root=root, seconds=args.playback_seconds)
        run_window(server, missing, shutdown)
        return 0
    finally:
        shutdown()


if __name__ == '__main__':
    sys.exit(main())
