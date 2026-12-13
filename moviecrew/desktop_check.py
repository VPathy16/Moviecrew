"""The desktop self-check: `python -m moviecrew.desktop --self-check result.json`.

Opens the real window on the running server and checks, without a click:

* the studio (`/`) and the editor (`/edit`) render, with no script errors;
* on macOS, Cmd+A/C/X/V in a text field of the studio, using real key
  events sent through the app (the system clipboard is put back after);
* if the film `editor-demo` exists (scripts/seed_editor_demo.py): the
  editor's keys (arrows, Cmd+B, Cmd+Z, Shift+Cmd+Z), whether playback
  starts without a user gesture, and about four seconds of playback
  measured in the page. The key check blades a clip and undoes it, so the
  demo film ends as it started, a few revisions later.

The result is written as JSON; the exit code is 0 only if nothing failed.
Playback numbers are measurements, not pass/fail, except that playback
which never moves the playhead is a failure.
"""
from __future__ import annotations

import json
import platform
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

from .desktop import _DIRECT, TITLE, app_menu, create_main_window, may_leave

DEMO_PROJECT = 'editor-demo'
LOAD_TIMEOUT_S = 30
PROXY_TIMEOUT_S = 180
BLANK = '<!doctype html><title>MovieCrew</title><body style="background:#17191d"></body>'

# Installed before any page script runs (macOS), so errors raised while
# modules load are caught too.
COLLECTOR_JS = """
window.__selfCheck = {errors: [], keys: []};
(() => {
  const push = (kind, detail) => window.__selfCheck.errors.push({kind, detail: String(detail).slice(0, 600)});
  addEventListener('error', (e) => {
    if (e.target && e.target !== window && (e.target.src || e.target.href)) push('resource', e.target.src || e.target.href);
    else push('error', `${e.message} at ${e.filename}:${e.lineno}:${e.colno}`);
  }, true);
  addEventListener('unhandledrejection', (e) => push('unhandledrejection', (e.reason && (e.reason.stack || e.reason.message)) || e.reason));
  addEventListener('keydown', (e) => {
    window.__selfCheck.keys.push({key: e.key, meta: e.metaKey, shift: e.shiftKey, target: e.target.tagName});
  }, true);
  const original = console.error;
  console.error = function (...args) {
    push('console.error', args.map(String).join(' '));
    return original.apply(this, args);
  };
})();
"""

STUDIO_STATE_JS = """
(() => {
  const library = document.getElementById('library');
  return {
    url: location.href, title: document.title, ready_state: document.readyState,
    collector: Boolean(window.__selfCheck), errors: window.__selfCheck ? window.__selfCheck.errors : [],
    sidebar: Boolean(document.getElementById('app-sidebar')),
    library_visible: Boolean(library && !library.hidden),
    film_cards: document.querySelectorAll('#project-grid .project-card').length,
  };
})()
"""

EDITOR_STATE_JS = """
(() => {
  const $ = (id) => document.getElementById(id);
  return {
    url: location.href, title: document.title, ready_state: document.readyState,
    collector: Boolean(window.__selfCheck), errors: window.__selfCheck ? window.__selfCheck.errors : [],
    landing_visible: !$('landing').hidden, editor_visible: !$('editor').hidden,
    landing_films: document.querySelectorAll('#landing-films a').length,
    film_title: $('film-title').textContent, clips: document.querySelectorAll('#tl-track .clip').length,
    lane_clips: document.querySelectorAll('#tl-lanes .lclip').length,
    menu_commands: window.movieCrew ? window.movieCrew.commands().length : 0,
    media_items: document.querySelectorAll('#browser-list > li').length,
    timecode: $('timecode').textContent, mode: $('viewer-mode').textContent,
    overlay_visible: !$('viewer-overlay').hidden, overlay_text: $('viewer-message').textContent,
    status: $('status').textContent, undo_enabled: !$('undo').disabled, redo_enabled: !$('redo').disabled,
    focus: document.activeElement ? document.activeElement.tagName : null,
    videos: [...document.querySelectorAll('#viewer-canvas video')].map((v) => ({
      visible: v.classList.contains('is-visible'), ready_state: v.readyState, has_source: Boolean(v.currentSrc),
      error: v.error ? v.error.code : null, paused: v.paused, muted: v.muted, volume: v.volume,
      current_time: v.currentTime,
    })),
  };
})()
"""

# Fetches the film's sequence into a global; read back by SEQUENCE_JS.
FETCH_SEQUENCE_JS = """
(() => {
  window.__selfCheckSequence = null;
  fetch('/api/projects/%s/sequence').then((r) => r.json()).then((body) => { window.__selfCheckSequence = body; });
  return true;
})()
"""
SEQUENCE_JS = 'window.__selfCheckSequence'

TEXT_FIELD_JS = """
(() => {
  const field = document.getElementById('home-idea');
  if (!field) return null;
  const value = %s;
  if (value !== null) { field.value = value; field.focus(); field.setSelectionRange(0, 0); }
  return {value: field.value, start: field.selectionStart, end: field.selectionEnd,
          focused: document.activeElement === field};
})()
"""

START_PROBE_JS = """
(() => {
  const tc = document.getElementById('timecode');
  const mode = document.getElementById('viewer-mode');
  const videos = [...document.querySelectorAll('#viewer-canvas video')];
  const quality = () => videos.map((v) => {
    const q = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null;
    return q ? {total: q.totalVideoFrames, dropped: q.droppedVideoFrames} : null;
  });
  const probe = window.__playProbe = {
    origin: performance.now(), running: true, key_at: null, changes: [], samples: [],
    frames: videos.map(() => []), quality_start: quality(), quality_end: null,
    has_vfc: videos.map((v) => typeof v.requestVideoFrameCallback === 'function'),
  };
  probe.finish = () => { probe.running = false; probe.quality_end = quality(); };
  const now = () => performance.now() - probe.origin;
  let shownText = tc.textContent;
  new MutationObserver(() => {
    if (!probe.running || tc.textContent === shownText) return;
    shownText = tc.textContent;
    probe.changes.push([now(), shownText]);
  })
    .observe(tc, {childList: true, characterData: true, subtree: true});
  videos.forEach((video, index) => {
    if (!probe.has_vfc[index]) return;
    const onFrame = (_, meta) => {
      if (!probe.running) return;
      probe.frames[index].push([now(), meta.mediaTime, meta.presentedFrames]);
      video.requestVideoFrameCallback(onFrame);
    };
    video.requestVideoFrameCallback(onFrame);
  });
  // A timer, not animation frames: those stop altogether while the window is covered.
  const timer = setInterval(() => {
    if (!probe.running) { clearInterval(timer); return; }
    const t = now();
    {
      probe.samples.push({t, tc: tc.textContent, mode: mode.textContent, videos: videos.map((v) => ({
        current_time: v.currentTime, paused: v.paused, muted: v.muted, volume: v.volume,
        visible: v.classList.contains('is-visible'), ready_state: v.readyState, rate: v.playbackRate,
      }))});
    }
  }, 100);
  return true;
})()
"""

MARK_KEY_JS = 'window.__playProbe.key_at = performance.now() - window.__playProbe.origin'

STOP_PROBE_JS = """
(() => {
  const p = window.__playProbe;
  p.finish();
  return {key_at: p.key_at, changes: p.changes, samples: p.samples, frames: p.frames,
          quality_start: p.quality_start, quality_end: p.quality_end, has_vfc: p.has_vfc,
          visibility: document.visibilityState, has_focus: document.hasFocus()};
})()
"""


def write_result(path, result) -> None:
    Path(path).write_text(json.dumps(result, indent=2, default=str) + '\n')


# ---- pure helpers -----------------------------------------------------------------


def timecode_frame(text: str, base: int) -> int:
    """'00:00:02:05' at timecode base 24 -> 53."""
    hh, mm, ss, ff = (int(part) for part in text.strip().lstrip('-').split(':'))
    return ((hh * 60 + mm) * 60 + ss) * base + ff


def timecode_base(rate: dict) -> int:
    return max(1, round(rate['num'] / rate['den']))


def cut_frames(sequence: dict) -> list[int]:
    """Timeline frames where each clip after the first starts."""
    cuts, position = [], 0
    for clip in sequence['primary']:
        take = clip['takes'][clip.get('active', 0)]
        position += take['source_out'] - take['source_in']
        cuts.append(position)
    return cuts[:-1]


def summarize_playback(probe: dict, rate: dict, cuts: list[int]) -> dict:
    """Numbers from a recorded playback run: what the playhead and the players did."""
    fps = rate['num'] / rate['den']
    base = timecode_base(rate)
    frame_ms = 1000 / fps
    changes = [(t, timecode_frame(tc, base)) for t, tc in probe['changes']]
    summary = {'expected_fps': round(fps, 3), 'playhead_updates': len(changes)}
    if not changes:
        summary.update(started=False, frames_advanced=0)
        return summary
    (t0, f0), (t1, f1) = changes[0], changes[-1]
    end = probe['samples'][-1]['t'] if probe['samples'] else t1
    wall_s = (t1 - t0) / 1000
    summary.update(
        started=True,
        start_latency_ms=round(t0 - probe['key_at'], 1) if probe.get('key_at') is not None else None,
        first_frame=f0, last_frame=f1, frames_advanced=f1 - f0,
        wall_seconds=round(wall_s, 3),
        recorded_seconds=round((end - (probe.get('key_at') or 0)) / 1000, 3),
        playhead_fps=round((f1 - f0) / wall_s, 2) if wall_s > 0 else None,
        frames_expected_for_wall_clock=round(wall_s * fps, 1),
    )
    gaps = []
    for (ta, fa), (tb, fb) in zip(changes, changes[1:]):
        if tb - ta > 2.5 * frame_ms or fb - fa > 2:
            near = [c for c in cuts if fa - 2 <= c <= fb + 2]
            gaps.append({'from_frame': fa, 'to_frame': fb, 'ms': round(tb - ta, 1), 'at_cut': near[0] if near else None})
    summary['max_gap_ms'] = round(max((tb - ta for (ta, _), (tb, _) in zip(changes, changes[1:])), default=0), 1)
    summary['gaps_over_2_5_frames'] = gaps
    crossed = [c for c in cuts if f0 < c <= f1]
    summary['cuts_crossed'] = crossed
    summary['cut_gaps_ms'] = {str(c): round(_gap_at(changes, c), 1) for c in crossed}
    summary['players'] = _players(probe)
    summary['audio'] = _audio(probe)
    return summary


def _gap_at(changes, cut):
    """Time between the last playhead frame before `cut` and the first at or after it."""
    for (ta, fa), (tb, fb) in zip(changes, changes[1:]):
        if fa < cut <= fb:
            return tb - ta
    return 0.0


def _players(probe):
    players = []
    span = None
    if probe['samples']:
        span = (probe['samples'][-1]['t'] - probe['samples'][0]['t']) / 1000
    for index, frames in enumerate(probe['frames']):
        samples = [s['videos'][index] for s in probe['samples']]
        times = [v['current_time'] for v in samples]
        moved = bool(times) and max(times) - min(times) > 0.04
        start, end = (probe['quality_start'] or [None] * 4)[index], (probe['quality_end'] or [None] * 4)[index]
        player = {
            'frame_callbacks': len(frames),
            'frame_callbacks_per_second': round(len(frames) / span, 2) if span else None,
            'current_time_moved': moved,
            'current_time_range': [round(min(times), 3), round(max(times), 3)] if times else None,
            'visible_in_samples': sum(1 for v in samples if v['visible']),
        }
        if start and end:
            player['decoded_frames'] = end['total'] - start['total']
            player['dropped_frames'] = end['dropped'] - start['dropped']
        players.append(player)
    return players


def _audio(probe):
    visible = [v for s in probe['samples'] for v in s['videos'] if v['visible']]
    playing = [v for v in visible if not v['paused']]
    return {
        'samples_with_a_visible_player': len(visible),
        'visible_player_playing': len(playing),
        'visible_player_unmuted_and_playing': sum(1 for v in playing if not v['muted'] and v['volume'] > 0),
        'volumes_seen': sorted({round(v['volume'], 3) for v in playing}),
    }


# ---- native (macOS) -----------------------------------------------------------------

CMD, SHIFT = 1 << 20, 1 << 17
KEYS = {
    'space': (' ', 49), 'a': ('a', 0), 'b': ('b', 11), 'c': ('c', 8), 'k': ('k', 40),
    'v': ('v', 9), 'x': ('x', 7), 'z': ('z', 6), 'Z': ('Z', 6),
    'right': ('', 124), 'home': ('', 115),
}


def native() -> bool:
    return sys.platform == 'darwin'


def on_main(fn, timeout=10):
    """Run `fn` on the AppKit main thread and return its value."""
    from PyObjCTools import AppHelper
    done, box = threading.Event(), {}

    def call():
        try:
            box['value'] = fn()
        except Exception as exc:  # re-raised on the calling thread
            box['error'] = exc
        finally:
            done.set()
    AppHelper.callAfter(call)
    if not done.wait(timeout):
        raise TimeoutError('the main thread did not answer')
    if 'error' in box:
        raise box['error']
    return box.get('value')


def screen_locked():
    try:
        import Quartz
        session = Quartz.CGSessionCopyCurrentDictionary() or {}
        return bool(session.get('CGSSessionScreenIsLocked', False))
    except ImportError:
        return None


def _webkit_view(window):
    from webview.platforms.cocoa import BrowserView
    return BrowserView.instances[window.uid].webview


def install_collector(window) -> None:
    def add():
        from WebKit import WKUserScript
        script = WKUserScript.alloc().initWithSource_injectionTime_forMainFrameOnly_(COLLECTOR_JS, 0, True)
        _webkit_view(window).configuration().userContentController().addUserScript_(script)
    on_main(add)


def focus_window(window) -> dict:
    def focus():
        from AppKit import NSApp
        ns_window = window.native
        # Above other apps' windows for the length of the check: a covered
        # window is "hidden" to WebKit, which then throttles frames and timers.
        ns_window.setLevel_(3)  # NSFloatingWindowLevel
        ns_window.orderFrontRegardless()
        NSApp.activateIgnoringOtherApps_(True)
        ns_window.makeKeyAndOrderFront_(None)
        ns_window.makeFirstResponder_(_webkit_view(window))
        return {'app_active': bool(NSApp.isActive()), 'window_key': bool(ns_window.isKeyWindow())}
    result = on_main(focus)
    time.sleep(0.2)
    return result


def press(window, key, flags=0, settle=0.25) -> None:
    """A key down and up, posted to the app's event queue like a real keystroke."""
    chars, code = KEYS[key]

    def post():
        from AppKit import NSApp, NSEvent
        from Foundation import NSProcessInfo
        number = window.native.windowNumber()
        for kind in (10, 11):  # key down, key up
            event = NSEvent.keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode_(
                kind, (0, 0), flags, NSProcessInfo.processInfo().systemUptime(), number, None, chars, chars, False, code)
            NSApp.sendEvent_(event)
    on_main(post)
    time.sleep(settle)


class Clipboard:
    """Saves the general pasteboard and puts it back afterwards."""

    def __init__(self):
        from AppKit import NSPasteboard
        self.board = NSPasteboard.generalPasteboard()
        self.saved = []

    def save(self):
        def read():
            return [{str(t): item.dataForType_(t) for t in item.types()} for item in (self.board.pasteboardItems() or [])]
        self.saved = on_main(read)

    def text(self):
        return on_main(lambda: self.board.stringForType_('public.utf8-plain-text'))

    def restore(self):
        def write():
            from AppKit import NSPasteboardItem
            self.board.clearContents()
            items = []
            for saved in self.saved:
                item = NSPasteboardItem.alloc().init()
                for kind, data in saved.items():
                    if data is not None:
                        item.setData_forType_(data, kind)
                items.append(item)
            if items:
                self.board.writeObjects_(items)
        on_main(write)


# ---- the run ------------------------------------------------------------------------


class Run:
    def __init__(self, window, base, seconds):
        self.window = window
        self.base = base
        self.seconds = seconds
        self.problems = []

    def js(self, script):
        return self.window.evaluate_js(script)

    def load(self, path) -> bool:
        self.window.events.loaded.clear()
        self.window.load_url(self.base + path)
        return self.window.events.loaded.wait(LOAD_TIMEOUT_S)

    def until(self, script, test, timeout):
        """Evaluate `script` until `test(value)` holds; (value, seconds waited)."""
        started = time.monotonic()
        value = None
        while time.monotonic() - started < timeout:
            value = self.js(script)
            if value is not None and test(value):
                break
            time.sleep(0.25)
        return value, round(time.monotonic() - started, 2)

    def check_errors(self, page, state):
        if state is None:
            self.problems.append(f'{page}: the page did not answer')
            return
        if native() and not state.get('collector'):
            self.problems.append(f'{page}: the error collector was not installed')
        for error in state.get('errors') or []:
            self.problems.append(f'{page}: {error["kind"]}: {error["detail"]}')

    # -- studio ------------------------------------------------------------------------

    def studio(self) -> dict:
        loaded = self.load('/')
        state, waited = self.until(STUDIO_STATE_JS, lambda s: s['library_visible'] and s['ready_state'] == 'complete', 10)
        time.sleep(1.0)  # let the film list request finish and anything it throws land
        state = self.js(STUDIO_STATE_JS)
        self.check_errors('studio', state)
        if not loaded:
            self.problems.append('studio: the page did not finish loading')
        if state and not (state['sidebar'] and state['library_visible']):
            self.problems.append('studio: the sidebar or the film library did not render')
        return {'loaded': loaded, 'waited_s': waited, 'state': state}

    def leave_guard(self) -> dict:
        """The Go menu asks before leaving a studio with unsaved changes (the question is answered here, not shown)."""
        self.js('window.__realConfirm = window.confirm; window.__asked = 0; '
                'window.confirm = () => { window.__asked += 1; return false; }')
        try:
            self.js('dirty = false')
            clean = may_leave(self.window)
            self.js('dirty = true')
            unsaved = may_leave(self.window)
            asked = self.js('window.__asked')
        finally:
            self.js('dirty = false; window.confirm = window.__realConfirm')
        result = {'clean_page_may_leave': clean, 'unsaved_page_may_leave': unsaved, 'questions_asked': asked}
        if not (clean is True and unsaved is False and asked == 1):
            self.problems.append(f'studio: the unsaved-changes question did not behave: {result}')
        return result

    def text_field(self) -> dict:
        if not native():
            return {'skipped': 'needs macOS key events'}
        sample = 'MovieCrew self-check text'
        clipboard = Clipboard()
        clipboard.save()
        steps = {}
        try:
            steps['focus'] = focus_window(self.window)
            self.js('window.__selfCheck.keys = []')
            self.js(TEXT_FIELD_JS % json.dumps(sample))
            press(self.window, 'a', CMD)
            state = self.js(TEXT_FIELD_JS % 'null')
            steps['select_all'] = state['start'] == 0 and state['end'] == len(sample)
            press(self.window, 'c', CMD)
            steps['copy'] = clipboard.text() == sample
            press(self.window, 'x', CMD)
            state = self.js(TEXT_FIELD_JS % 'null')
            steps['cut'] = state['value'] == '' and clipboard.text() == sample
            press(self.window, 'v', CMD)
            state = self.js(TEXT_FIELD_JS % 'null')
            steps['paste'] = state['value'] == sample
            steps['page_saw'] = self.js('window.__selfCheck.keys')
        finally:
            self.js(TEXT_FIELD_JS % '""')
            clipboard.restore()
        self.report_keys('text field', steps, ('select_all', 'copy', 'cut', 'paste'))
        return steps

    # -- editor ------------------------------------------------------------------------

    def demo_exists(self) -> bool:
        try:
            with _DIRECT.open(f'{self.base}/api/projects/{DEMO_PROJECT}', timeout=5) as response:
                return response.status == 200
        except OSError:
            return False

    def editor(self, demo) -> dict:
        path = f'/edit?project={DEMO_PROJECT}' if demo else '/edit'
        loaded = self.load(path)
        if demo:
            test = lambda s: s['editor_visible'] and s['clips'] > 0  # noqa: E731
        else:
            test = lambda s: s['landing_visible'] and s['ready_state'] == 'complete'  # noqa: E731
        state, waited = self.until(EDITOR_STATE_JS, test, 20)
        time.sleep(0.5)
        state = self.js(EDITOR_STATE_JS)
        self.check_errors('editor', state)
        if not loaded:
            self.problems.append('editor: the page did not finish loading')
        if state and not test(state):
            self.problems.append('editor: the ' + ('timeline' if demo else 'film list') + ' did not render')
        if demo and state and not state.get('menu_commands'):
            self.problems.append('editor: the Timeline and Playback menus have no editor to drive (window.movieCrew is missing)')
        return {'path': path, 'loaded': loaded, 'waited_s': waited, 'state': state}

    def wait_playable(self):
        def ready(s):
            return (s['editor_visible'] and not s['overlay_visible']
                    and any(v['visible'] and v['ready_state'] >= 2 for v in s['videos']))
        return self.until(EDITOR_STATE_JS, ready, PROXY_TIMEOUT_S)

    def sequence(self):
        self.js(FETCH_SEQUENCE_JS % DEMO_PROJECT)
        body, _ = self.until(SEQUENCE_JS, lambda b: bool(b), 10)
        return body

    def keys(self) -> dict:
        """Arrows, Cmd+B, Cmd+Z and Shift+Cmd+Z in the editor; leaves the film as it found it."""
        if not native():
            return {'skipped': 'needs macOS key events'}
        result = {'focus': focus_window(self.window)}
        self.js('document.activeElement && document.activeElement.blur()')
        self.js('window.__selfCheck.keys = []')
        before = self.sequence()
        count = len(before['sequence']['primary'])
        press(self.window, 'home')
        for _ in range(6):
            press(self.window, 'right', settle=0.1)
        state = self.js(EDITOR_STATE_JS)
        result['arrows_timecode'] = state['timecode']
        result['arrows'] = state['timecode'] == '00:00:00:06'

        def clips_become(n):
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                body = self.sequence()
                if body and len(body['sequence']['primary']) == n:
                    return True
                time.sleep(0.25)
            return False
        press(self.window, 'b', CMD)
        result['cmd_b_blades'] = clips_become(count + 1)
        press(self.window, 'z', CMD)
        result['cmd_z_undoes'] = clips_become(count)
        press(self.window, 'Z', CMD | SHIFT)
        result['shift_cmd_z_redoes'] = clips_become(count + 1)
        press(self.window, 'z', CMD)
        result['cmd_z_again'] = clips_become(count)
        after = self.sequence()
        result['film_restored'] = after['sequence'] == before['sequence']
        result['page_saw'] = self.js('window.__selfCheck.keys')
        result['revisions'] = [before['revision'], after['revision']]
        if not result['film_restored']:
            result['put_back_through_api'] = self.restore_film(before['revision'], after['revision'])
        self.report_keys('editor keys', result, ('arrows', 'cmd_b_blades', 'cmd_z_undoes', 'shift_cmd_z_redoes',
                                                 'cmd_z_again', 'film_restored'))
        return result

    def report_keys(self, area, result, names):
        """Key results count only when the window was the active one, as it is under a user's hands.

        Otherwise AppKit skips menu shortcuts and hands the key straight to the
        view, which is not the path a real keystroke takes.
        """
        result['representative'] = bool(result['focus']['window_key'])
        if not result['representative']:
            self.problems.append(f'{area}: not verified, the window never became the active window '
                                 f'(screen locked: {screen_locked()}); results recorded for diagnosis only')
            return
        for name in names:
            if not result.get(name):
                self.problems.append(f'{area}: {name} failed')

    def restore_film(self, revision, base_revision):
        """Put the demo film back to `revision` if the key check left it changed."""
        import urllib.request
        import uuid
        request = urllib.request.Request(
            f'{self.base}/api/projects/{DEMO_PROJECT}/sequence/restore', method='POST',
            data=json.dumps({'revision': revision, 'base_revision': base_revision,
                             'request_id': uuid.uuid4().hex}).encode(),
            headers={'Content-Type': 'application/json'})
        try:
            with _DIRECT.open(request, timeout=10) as response:
                return response.status == 200
        except OSError:
            return False

    def playback(self) -> dict:
        result = {}
        self.load(f'/edit?project={DEMO_PROJECT}')  # a fresh page: no key or click has reached it yet
        state, waited = self.wait_playable()
        result['proxy_wait_s'] = waited
        if not state or state['overlay_visible']:
            self.problems.append('playback: the demo film never became playable: '
                                 + (state['overlay_text'] if state else 'no answer'))
            result['state'] = state
            return result
        body = self.sequence()
        rate = body['sequence']['rate']
        cuts = cut_frames(body['sequence'])
        result['cuts'] = cuts

        # 1. Fresh page, no user gesture yet: does a scripted Play start playback?
        self.js("document.getElementById('play').click()")
        time.sleep(1.5)
        state = self.js(EDITOR_STATE_JS)
        result['plays_without_user_gesture'] = state['timecode'] != '00:00:00:00'
        result['without_gesture_state'] = {k: state[k] for k in ('timecode', 'mode', 'status', 'videos')}
        if state['mode']:
            self.js("document.getElementById('play').click()")
        if not native():
            return result

        # 2. Reload (no gesture history), park a second before the first cut, play with Space.
        self.load(f'/edit?project={DEMO_PROJECT}')
        self.wait_playable()
        result['focus'] = focus_window(self.window)
        self.js('document.activeElement && document.activeElement.blur()')
        press(self.window, 'home')
        start = max(0, (cuts[0] if cuts else 0) - timecode_base(rate))
        for _ in range(start // 10):
            press(self.window, 'right', SHIFT, settle=0.1)
        self.until(EDITOR_STATE_JS, lambda s: not s['overlay_visible'], 10)
        time.sleep(0.5)
        self.js(START_PROBE_JS)
        self.js(MARK_KEY_JS)
        press(self.window, 'space', settle=0)
        time.sleep(self.seconds)
        probe = self.js(STOP_PROBE_JS)
        press(self.window, 'k')
        stopped = self.js(EDITOR_STATE_JS)
        result['k_stops'] = stopped['mode'] == ''
        result['visibility'] = probe['visibility']
        result['page_had_focus'] = probe['has_focus']
        result['measured'] = summarize_playback(probe, rate, cuts)
        if probe['visibility'] != 'visible':
            self.problems.append('playback: the window was not visible while recording (screen locked, '
                                 'or covered), so WebKit throttled it; the numbers do not describe real playback')
        result['raw'] = {k: probe[k] for k in ('key_at', 'changes', 'quality_start', 'quality_end', 'has_vfc')}
        result['raw']['samples'] = probe['samples'][::5]
        if not result['measured']['started'] or result['measured']['frames_advanced'] <= 0:
            self.problems.append('playback: Space did not move the playhead')
        if not result['k_stops']:
            self.problems.append('playback: K did not stop playback')
        return result


def tools() -> dict:
    """Where the app found its helpers, and whether its bundled files are really on disk."""
    import shutil
    from .portal.edit_page import EDIT_DIR
    from .previz import SCENE_SCRIPT, find_blender
    return {'ffmpeg': shutil.which('ffmpeg'), 'ffprobe': shutil.which('ffprobe'), 'blender': find_blender(),
            'previz_script': str(SCENE_SCRIPT), 'previz_script_exists': SCENE_SCRIPT.is_file(),
            'editor_files': str(EDIT_DIR), 'editor_files_exist': (EDIT_DIR / 'app.js').is_file()}


def pywebview_version():
    try:
        from webview._version import __version__
        return __version__
    except ImportError:
        return None


def run_self_check(server, output, *, missing, path_added, health_s, root, seconds) -> int:
    import webview
    started = time.monotonic()
    result = {
        'ok': False,
        'started_at': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'frozen': bool(getattr(sys, 'frozen', False)),
        'executable': sys.executable,
        'python': platform.python_version(),
        'platform': platform.platform(),
        'pywebview': pywebview_version(),
        'data_root': str(root),
        'path_added': path_added,
        'missing_tools': missing,
        'server': {'url': server.url, 'health_s': round(health_s, 3)},
        'tools': tools(),
    }
    window = create_main_window(server, [], content={'html': BLANK})
    run = Run(window, server.url, seconds)
    if missing:
        run.problems.append('missing tools: ' + ', '.join(missing))
    if not (result['tools']['previz_script_exists'] and result['tools']['editor_files_exist']):
        run.problems.append('bundled files are missing: ' + json.dumps(result['tools']))

    def probe():
        try:
            window.events.shown.wait(LOAD_TIMEOUT_S)
            if native():
                install_collector(window)
            result['user_agent'] = window.evaluate_js('navigator.userAgent')
            result['screen_locked'] = screen_locked() if native() else None
            result['studio'] = run.studio()
            result['leave_guard'] = run.leave_guard()
            result['text_field'] = run.text_field()
            demo = run.demo_exists()
            result['demo_film'] = demo
            result['editor'] = run.editor(demo)
            if demo:
                result['editor_keys'] = run.keys()
                result['playback'] = run.playback()
            else:
                result['playback'] = {'skipped': f'no film "{DEMO_PROJECT}" in this data folder; '
                                                  'create it with scripts/seed_editor_demo.py'}
        except Exception as exc:
            run.problems.append(f'self-check stopped: {type(exc).__name__}: {exc}')
        finally:
            window.destroy()

    webview.start(probe, menu=app_menu(window, server.url))
    result['problems'] = run.problems
    result['ok'] = not run.problems
    result['duration_s'] = round(time.monotonic() - started, 1)
    write_result(output, result)
    print(f'{TITLE} self-check: {"ok" if result["ok"] else "FAILED"} -> {output}')
    for problem in run.problems:
        print('  ' + problem)
    return 0 if result['ok'] else 1
