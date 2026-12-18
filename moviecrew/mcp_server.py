"""MovieCrew as an MCP server: an agent makes a film through the studio.

    python -m moviecrew.mcp_server            # stdio, for Claude and other MCP clients
    POST /mcp on a running studio             # the same tools over HTTP

Standard library only. The server is a thin, careful client of a running
studio's HTTP API (`MOVIECREW_URL`, default http://127.0.0.1:8000): every tool
is one or two of the calls the studio's own pages make, so an agent can do
what a person can do there and nothing else.

Money is the part that needs care. Generation through a connected provider
costs real money, and an agent must not be able to spend it freely:

* With no budget set, only free work runs (the offline previews and anything
  the studio estimates at $0). `MOVIECREW_MCP_BUDGET_USD` sets the total this
  server may ever spend; the running total is kept in a small ledger file so
  it survives restarts.
* Every paid call is estimated first. The caller must pass `max_cost_usd`
  at or above that estimate — a number it can only know by asking for the
  estimate, which is the moment to check with its user.
* A price the studio cannot estimate is refused unless the caller names a
  `max_cost_usd`; that whole amount is then counted against the budget.

Long work (planning, video, export) is started and then checked, never
waited on inside one call beyond a short, bounded `wait_s`.
"""

from __future__ import annotations

import json
import math
import os
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any, Callable, Optional

SERVER_NAME = 'moviecrew'
SERVER_VERSION = '0.1.0'
PROTOCOL_VERSIONS = ('2025-06-18', '2025-03-26', '2024-11-05')
ANIMATIC_WARNING = ('Following the animatic is not tested with a real video model. It may ignore the camera or change the look of the shot. '
                    'Tell the user, and compare one take with it and one without before spending more.')
URL_ENV = 'MOVIECREW_URL'
ACCESS_ENV = 'MOVIECREW_ACCESS_CODE'
BUDGET_ENV = 'MOVIECREW_MCP_BUDGET_USD'
LEDGER_ENV = 'MOVIECREW_MCP_LEDGER'
DEFAULT_URL = 'http://127.0.0.1:8000'
MAX_WAIT_S = 30
POLL_S = 1.0
SETTLED = ('complete', 'failed', 'uncertain', 'waiting')

INSTRUCTIONS = (
    'MovieCrew turns an idea into a short film. The usual order: create_film, then get_film '
    '(with wait_s) until planning is complete; optionally render_animatic to check the camera plan for free; generate_image for each shot; generate_video for '
    'each shot; add_to_timeline for each finished video; export_film; list_videos until the export '
    'is complete. Generation can cost real money: call estimate_image / estimate_video first, tell '
    'the user the price, and pass it as max_cost_usd only once they agree. studio_status shows '
    'what is connected and how much budget is left.'
)


class ToolError(Exception):
    """A tool could not do what was asked; the message is shown to the agent."""


# --- the studio ----------------------------------------------------------------


Transport = Callable[[str, str, Optional[dict]], tuple[int, Any]]


def http_transport(base_url: str, timeout: float = 120.0) -> Transport:
    base = base_url.rstrip('/')

    def send(method: str, path: str, body: Optional[dict]) -> tuple[int, Any]:
        data = None if body is None else json.dumps(body).encode()
        headers = {'Content-Type': 'application/json'} if data is not None else {}
        code = os.environ.get(ACCESS_ENV, '').strip()
        if code:  # a studio that asks for its access code (see portal/access.py)
            headers['X-MovieCrew-Access'] = code
        request = urllib.request.Request(base + path, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                return response.status, _json(response.read())
        except urllib.error.HTTPError as exc:
            return exc.code, _json(exc.read())
        except (urllib.error.URLError, OSError) as exc:
            raise ToolError(f'The MovieCrew studio at {base} is not reachable ({exc}). '
                            f'Start it with `python -m moviecrew.portal`, or set {URL_ENV}.') from exc
    return send


def _json(raw: bytes) -> Any:
    try:
        return json.loads(raw.decode() or 'null')
    except (ValueError, UnicodeDecodeError):
        return None


class Studio:
    def __init__(self, base_url: str, transport: Optional[Transport] = None):
        self.base_url = base_url.rstrip('/')
        self._send = transport or http_transport(self.base_url)

    def call(self, method: str, path: str, body: Optional[dict] = None) -> Any:
        status, data = self._send(method, path, body)
        if status >= 400:
            detail = None
            if isinstance(data, dict):
                detail = data.get('detail') or data.get('error')
            if isinstance(detail, list):  # request validation: one line per problem
                detail = '; '.join(str(item.get('msg', item)) if isinstance(item, dict) else str(item) for item in detail)
            raise ToolError(str(detail) if detail else f'The studio answered {status} for {method} {path}')
        return data

    def get(self, path: str) -> Any:
        return self.call('GET', path)

    def post(self, path: str, body: Optional[dict] = None) -> Any:
        return self.call('POST', path, body if body is not None else {})

    def link(self, path: Optional[str]) -> Optional[str]:
        return self.base_url + path if path else None


# --- money ----------------------------------------------------------------------


class Budget:
    """What this server may spend in total, and what it has spent so far."""

    def __init__(self, limit_usd: float = 0.0, ledger: Optional[Path] = None):
        self.limit = max(0.0, float(limit_usd))
        self.ledger = ledger
        self._lock = threading.Lock()

    @classmethod
    def from_env(cls) -> 'Budget':
        try:
            limit = float(os.environ.get(BUDGET_ENV, '0') or 0)
        except ValueError:
            limit = 0.0
        if not math.isfinite(limit):
            limit = 0.0
        ledger = os.environ.get(LEDGER_ENV)
        return cls(limit, Path(ledger) if ledger else Path.home() / '.moviecrew' / 'mcp-spend.json')

    def _read(self) -> dict:
        if self.ledger is None or not self.ledger.is_file():
            return {'spent_usd': 0.0, 'entries': []}
        try:
            data = json.loads(self.ledger.read_text())
            return {'spent_usd': float(data.get('spent_usd', 0.0)), 'entries': list(data.get('entries', []))}
        except (ValueError, OSError, TypeError):
            # An unreadable ledger must not quietly reset spending to zero.
            raise ToolError(f'The spending record at {self.ledger} could not be read. Fix or remove it before paid work.')

    @property
    def spent(self) -> float:
        return self._read()['spent_usd']

    def summary(self) -> dict:
        spent = self.spent
        return {'budget_usd': self.limit, 'spent_usd': round(spent, 4), 'remaining_usd': round(max(0.0, self.limit - spent), 4),
                'paid_generation': 'allowed up to the remaining budget' if self.limit > spent else
                f'off: only free work runs. Set {BUDGET_ENV} to allow paid generation.'}

    def approve(self, estimate: Optional[float], max_cost: Optional[float], what: str) -> float:
        """The amount to count for this call, or a ToolError saying why it may not run."""
        if estimate is not None and estimate <= 0:
            return 0.0
        if max_cost is None:
            price = 'has no estimate' if estimate is None else f'is estimated at ${estimate:.2f}'
            raise ToolError(f'{what} {price}. Tell the user, and if they agree call again with max_cost_usd set to what they approve.')
        if max_cost < 0 or not math.isfinite(max_cost):
            raise ToolError('max_cost_usd must be zero or more.')
        if estimate is not None and estimate > max_cost + 1e-9:
            raise ToolError(f'{what} is estimated at ${estimate:.2f}, above the max_cost_usd of ${max_cost:.2f}. Nothing was started.')
        amount = max_cost if estimate is None else estimate
        with self._lock:
            remaining = self.limit - self.spent
        if amount > remaining + 1e-9:
            raise ToolError(f'{what} would cost ${amount:.2f} but ${max(0.0, remaining):.2f} of the ${self.limit:.2f} budget is left. '
                            f'Nothing was started. The person running this server can raise {BUDGET_ENV}.')
        return amount

    def record(self, amount: float, what: str, film_id: str) -> None:
        if amount <= 0 or self.ledger is None:
            return
        with self._lock:
            data = self._read()
            data['spent_usd'] = round(data['spent_usd'] + amount, 6)
            data['entries'] = (data['entries'] + [{'at': time.time(), 'usd': amount, 'what': what, 'film': film_id}])[-500:]
            self.ledger.parent.mkdir(parents=True, exist_ok=True)
            temp = self.ledger.with_suffix('.tmp')
            temp.write_text(json.dumps(data, indent=1))
            temp.replace(self.ledger)


# --- helpers ----------------------------------------------------------------------


def _quote(value: str) -> str:
    return urllib.parse.quote(str(value), safe='')


def _film_path(film_id: str) -> str:
    return '/api/projects/' + _quote(film_id)


def _shots(film: dict) -> list[dict]:
    return [shot for scene in film['project'].get('scenes', []) for shot in scene.get('shots', [])]


def _shot(film: dict, shot_id: str) -> dict:
    for shot in _shots(film):
        if shot['id'] == shot_id:
            return shot
    raise ToolError(f'This film has no shot {shot_id!r}. get_film lists its shots.')


def _planned(film: dict) -> None:
    status = (film.get('plan_progress') or {}).get('status')
    if status != 'complete':
        raise ToolError(f'The crew is still planning this film (status: {status}). Call get_film with wait_s and try again.')


def _shot_prompt(shot: dict) -> str:
    return (shot.get('image_prompt') or shot.get('description') or '').strip()


def _motion_prompt(shot: dict) -> str:
    parts = [shot.get('action') or shot.get('description') or '', shot.get('camera_move') and f"Camera: {shot['camera_move']}"]
    return '. '.join(part.strip().rstrip('.') for part in parts if part and part.strip())


def _wait(seconds: Any) -> float:
    try:
        return max(0.0, min(float(seconds or 0), MAX_WAIT_S))
    except (TypeError, ValueError):
        return 0.0


def _video_view(studio: Studio, film_id: str, item: dict) -> dict:
    view = {'id': item['id'], 'kind': item.get('kind'), 'status': item.get('status'), 'shot_id': item.get('shot_id') or None,
            'model': item.get('model'), 'duration_s': item.get('duration_s'), 'offline_preview': bool(item.get('offline'))}
    if item.get('error'):
        view['error'] = item['error']
    if item.get('status') == 'complete':
        path = f"{_film_path(film_id)}/film-media/{_quote(item['id'])}"
        view['url'] = studio.link(path + ('?download=true' if item.get('kind') == 'export' else ''))
    return view


# --- tools ----------------------------------------------------------------------------


class Tools:
    def __init__(self, studio: Studio, budget: Budget, sleep: Callable[[float], None] = time.sleep):
        self.studio = studio
        self.budget = budget
        self.sleep = sleep

    # studio ---------------------------------------------------------------------------

    def studio_status(self) -> dict:
        health = self.studio.get('/api/health')
        return {'studio': self.studio.base_url, 'story_provider': health.get('default_backend') or 'none connected (demo films only)',
                'spending': self.budget.summary()}

    def list_films(self) -> dict:
        films = self.studio.get('/api/projects').get('projects', [])
        return {'films': [{'film_id': film['id'], 'title': film.get('title') or 'Untitled film', 'updated': film.get('updated')} for film in films]}

    def create_film(self, concept: str, genre: str = '', film_type: str = 'Short film', language: str = 'English',
                    target_duration_s: Optional[float] = None, demo: bool = False) -> dict:
        body = {'concept': concept, 'genre': genre, 'film_type': film_type, 'language': language}
        if target_duration_s:
            body['target_duration_s'] = target_duration_s
        if demo:
            body['backend'] = 'mock'
        started = self.studio.post('/api/plan', body)
        return {'film_id': started['session_id'], 'planning': started.get('status'),
                'next': 'Call get_film with wait_s until planning is complete.',
                'open_in_studio': self.studio.link('/studio?project=' + _quote(started['session_id']))}

    def get_film(self, film_id: str, wait_s: float = 0) -> dict:
        deadline = time.monotonic() + _wait(wait_s)
        while True:
            film = self.studio.get(_film_path(film_id))
            progress = film.get('plan_progress') or {}
            if progress.get('status') in ('complete', 'failed') or time.monotonic() >= deadline:
                break
            self.sleep(POLL_S)
        project = film['project']
        chosen = {frame['shot_id']: frame for frame in film.get('frames', []) if frame.get('image_url')}
        videos: dict[str, list] = {}
        if progress.get('status') == 'complete':
            for item in self.studio.get(_film_path(film_id) + '/videos').get('items', []):
                if item.get('kind') == 'video' and item.get('shot_id'):
                    videos.setdefault(item['shot_id'], []).append({'video_id': item['id'], 'status': item.get('status')})
        scenes = []
        for scene in project.get('scenes', []):
            shots = []
            for shot in scene.get('shots', []):
                entry = {'shot_id': shot['id'], 'description': shot.get('description'), 'duration_s': shot.get('duration_s'),
                         'camera': ', '.join(part for part in (shot.get('framing'), shot.get('lens'), shot.get('camera_move')) if part)}
                frame = chosen.get(shot['id'])
                if frame:
                    entry['image'] = {'image_version_id': frame['version_id'], 'url': self.studio.link(frame['image_url'])}
                if videos.get(shot['id']):
                    entry['videos'] = videos[shot['id']]
                shots.append(entry)
            scenes.append({'scene_id': scene['id'], 'title': scene.get('title'), 'summary': scene.get('summary'), 'shots': shots})
        result = {'film_id': film_id, 'title': project.get('title') or 'Untitled film', 'logline': project.get('logline'),
                  'planning': {key: progress.get(key) for key in ('status', 'stage', 'scene_count', 'shot_count') if progress.get(key) is not None},
                  'scenes': scenes, 'open_in_studio': self.studio.link('/studio?project=' + _quote(film_id))}
        if progress.get('error') or film.get('error'):
            result['error'] = progress.get('error') or film.get('error')
        return result

    def list_models(self, film_id: str, search: str = '') -> dict:
        needle = search.strip().lower()
        images = [{'id': model['id'], 'name': model.get('name')} for model in self.studio.get('/api/image-models').get('models', [])
                  if not needle or needle in (model['id'] + ' ' + str(model.get('name', ''))).lower()]
        found = self.studio.get(_film_path(film_id) + '/video-models')
        videos = [{'id': model['id'], 'name': model.get('name'), 'lengths_s': model.get('durations') or f"1-{model.get('duration_max')}",
                   'shapes': model.get('ratios'), 'sizes': model.get('resolutions'), 'sound': bool(model.get('audio')),
                   'can_follow_animatic': bool(model.get('camera_reference')),
                   'starts_from_image': 'first_frame' in (model.get('frame_positions') or []),
                   'takes_character_references': bool(model.get('character_references'))}
                  for model in found.get('models', []) if not needle or needle in (model['id'] + ' ' + str(model.get('name', ''))).lower()]
        result = {'image_models': images[:25], 'video_models': videos[:25], 'video_provider_connected': not found.get('offline')}
        if len(images) > 25:
            result['more_image_models'] = f'{len(images) - 25} more; narrow with search.'
        return result

    # images ----------------------------------------------------------------------------

    def _image_body(self, film: dict, shot_id: str, prompt: str, model: str) -> dict:
        _planned(film)
        text = prompt.strip() or _shot_prompt(_shot(film, shot_id))
        if not text:
            raise ToolError('This shot has no description to draw from; pass a prompt.')
        return {'model': model or 'offline', 'prompt': text}

    def estimate_image(self, film_id: str, shot_id: str, prompt: str = '', model: str = 'offline') -> dict:
        body = self._image_body(self.studio.get(_film_path(film_id)), shot_id, prompt, model)
        found = self.studio.post(_film_path(film_id) + '/image-estimate', {**body, 'shot_id': shot_id})
        return {'estimated_cost_usd': found.get('estimated_cost_usd'), 'note': found.get('note'), 'model': body['model'], 'prompt': body['prompt']}

    def generate_image(self, film_id: str, shot_id: str, prompt: str = '', model: str = 'offline', max_cost_usd: Optional[float] = None) -> dict:
        body = self._image_body(self.studio.get(_film_path(film_id)), shot_id, prompt, model)
        estimate = self.studio.post(_film_path(film_id) + '/image-estimate', {**body, 'shot_id': shot_id}).get('estimated_cost_usd')
        amount = self.budget.approve(estimate, max_cost_usd, 'This image')
        made = self.studio.post(f'{_film_path(film_id)}/shots/{_quote(shot_id)}/images', body)
        frames = [frame for frame in made.get('frames', []) if frame.get('shot_id') == shot_id]
        if not frames:
            raise ToolError('The studio made no image for this shot.')
        frame = frames[-1]
        actual = frame.get('cost_usd')
        self.budget.record(actual if isinstance(actual, (int, float)) and actual > 0 else amount, f'image for {shot_id}', film_id)
        return {'image_version_id': frame['version_id'], 'url': self.studio.link(frame.get('image_url')), 'model': frame.get('model'),
                'cost_usd': actual if actual is not None else amount, 'prompt': frame.get('prompt_used')}

    # video ------------------------------------------------------------------------------

    def _video_body(self, film_id: str, shot_id: str, prompt: str, model: str, duration_s: Optional[int], resolution: str,
                    aspect_ratio: str, audio: bool, image_version_id: str, follow_animatic: bool = False) -> dict:
        film = self.studio.get(_film_path(film_id))
        _planned(film)
        shot = _shot(film, shot_id)
        frame_id = image_version_id or next((frame['version_id'] for frame in film.get('frames', [])
                                             if frame.get('shot_id') == shot_id and frame.get('image_url')), '')
        if not frame_id:
            raise ToolError(f'Shot {shot_id} has no image yet. Call generate_image first; the video starts from that picture.')
        models = self.studio.get(_film_path(film_id) + '/video-models').get('models', [])
        entry = next((m for m in models if m['id'] == model), None) if model else (models[0] if models else None)
        if entry is None:
            raise ToolError(f'No video model {model!r} is available. list_models shows what is.' if model else 'No video model is available.')
        lengths = entry.get('durations') or list(range(1, int(entry.get('duration_max') or 5) + 1))
        wanted = duration_s or shot.get('duration_s') or 5
        length = min(lengths, key=lambda n: abs(n - wanted))
        sizes, shapes = entry.get('resolutions') or ['720p'], entry.get('ratios') or ['16:9']
        if resolution and resolution not in sizes:
            raise ToolError(f'{entry["id"]} makes {", ".join(sizes)}, not {resolution}.')
        if aspect_ratio and aspect_ratio not in shapes:
            raise ToolError(f'{entry["id"]} makes {", ".join(shapes)}, not {aspect_ratio}.')
        if audio and not entry.get('audio'):
            raise ToolError(f'{entry["id"]} makes silent video; call again without audio or pick another model.')
        text = prompt.strip() or _motion_prompt(shot)
        if not text:
            raise ToolError('This shot has no description to animate; pass a prompt.')
        camera = ''
        if follow_animatic:
            if not entry.get('camera_reference'):
                able = [m['id'] for m in models if m.get('camera_reference')]
                raise ToolError(f'{entry["id"]} does not accept a reference video, so it cannot follow the animatic. '
                                + (f'Models that can: {", ".join(able)}.' if able else 'No connected model can.'))
            previews = [item for item in self.studio.get(_film_path(film_id) + '/videos').get('items', [])
                        if item.get('previz') and item.get('animatic') and item.get('shot_id') == shot_id and item.get('status') == 'complete']
            if not previews:
                raise ToolError(f'Shot {shot_id} has no finished camera preview. Call render_animatic (with wait_s) first.')
            camera = max(previews, key=lambda item: item.get('created') or 0)['id']
        return {'shot_id': shot_id, 'camera_reference_id': camera, 'frame_id': frame_id, 'prompt': text, 'model': entry['id'], 'duration_s': int(length),
                'aspect_ratio': aspect_ratio or ('16:9' if '16:9' in shapes else shapes[0]),
                'resolution': resolution or ('720p' if '720p' in sizes else sizes[0]), 'audio': bool(audio)}

    def estimate_video(self, film_id: str, shot_id: str, prompt: str = '', model: str = '', duration_s: Optional[int] = None,
                       resolution: str = '', aspect_ratio: str = '', audio: bool = False, image_version_id: str = '',
                       follow_animatic: bool = False) -> dict:
        body = self._video_body(film_id, shot_id, prompt, model, duration_s, resolution, aspect_ratio, audio, image_version_id, follow_animatic)
        found = self.studio.post(_film_path(film_id) + '/video-estimate', {**body, 'request_id': str(uuid.uuid4())})
        return {'estimated_cost_usd': found.get('cost'), 'offline_preview': bool(found.get('offline')),
                'follows_animatic': bool(body['camera_reference_id']),
                **({'warning': ANIMATIC_WARNING} if body['camera_reference_id'] else {}),
                **{key: body[key] for key in ('model', 'duration_s', 'resolution', 'aspect_ratio', 'audio', 'prompt')}}

    def generate_video(self, film_id: str, shot_id: str, prompt: str = '', model: str = '', duration_s: Optional[int] = None,
                       resolution: str = '', aspect_ratio: str = '', audio: bool = False, image_version_id: str = '',
                       follow_animatic: bool = False, max_cost_usd: Optional[float] = None) -> dict:
        body = self._video_body(film_id, shot_id, prompt, model, duration_s, resolution, aspect_ratio, audio, image_version_id, follow_animatic)
        body['request_id'] = str(uuid.uuid4())
        estimate = self.studio.post(_film_path(film_id) + '/video-estimate', body).get('cost')
        amount = self.budget.approve(estimate, max_cost_usd, 'This video')
        job = self.studio.post(_film_path(film_id) + '/videos', body)
        self.budget.record(amount, f'video for {shot_id}', film_id)
        return {'video_id': job['id'], 'status': job.get('status'), 'cost_usd': amount, 'model': body['model'], 'duration_s': body['duration_s'],
                'follows_animatic': bool(body['camera_reference_id']),
                **({'warning': ANIMATIC_WARNING} if body['camera_reference_id'] else {}),
                'next': 'Call list_videos with wait_s until it is complete, then add_to_timeline.'}

    def list_videos(self, film_id: str, wait_s: float = 0) -> dict:
        deadline = time.monotonic() + _wait(wait_s)
        while True:
            items = self.studio.get(_film_path(film_id) + '/videos').get('items', [])
            if all(item.get('status') in SETTLED for item in items) or time.monotonic() >= deadline:
                break
            self.sleep(POLL_S)
        views = [_video_view(self.studio, film_id, item) for item in sorted(items, key=lambda item: item.get('created') or 0)]
        return {'videos': [view for view in views if view['kind'] == 'video'], 'exports': [view for view in views if view['kind'] == 'export'],
                'still_working': sum(1 for item in items if item.get('status') not in SETTLED)}

    def render_animatic(self, film_id: str, wait_s: float = 0) -> dict:
        started = self.studio.post(_film_path(film_id) + '/animatic')
        shots = started['shots']
        deadline = time.monotonic() + _wait(wait_s)
        while any(entry['item'].get('status') not in SETTLED for entry in shots) and time.monotonic() < deadline:
            self.sleep(POLL_S)
            fresh = {item['id']: item for item in self.studio.get(_film_path(film_id) + '/videos').get('items', [])}
            for entry in shots:
                entry['item'] = fresh.get(entry['item']['id'], entry['item'])
        views = []
        for entry in shots:
            item, camera = entry['item'], entry['item'].get('camera') or {}
            view = {'shot_id': entry['shot_id'], 'video_id': item['id'], 'status': item.get('status'), 'camera_as_written': camera.get('written')}
            if camera.get('notes'):
                view['not_understood'] = camera['notes']
            if item.get('error'):
                view['error'] = item['error']
            if item.get('status') == 'complete':
                view['url'] = self.studio.link(f"{_film_path(film_id)}/film-media/{_quote(item['id'])}")
            views.append(view)
        return {'shots': views, 'still_working': sum(1 for view in views if view['status'] not in SETTLED),
                'watch': self.studio.link('/studio?project=' + _quote(film_id)) + ' (Storyboard, then Watch the animatic)'}

    # the timeline -------------------------------------------------------------------------

    def _timeline_view(self, film_id: str, stored: dict) -> dict:
        sequence = stored['sequence']
        rate = sequence['rate']
        secs = lambda frames: round(frames * rate['den'] / rate['num'], 2)  # noqa: E731
        clips, at = [], 0
        for index, clip in enumerate(sequence['primary']):
            take = clip['takes'][clip['active']]
            length = take['source_out'] - take['source_in']
            clips.append({'position': index, 'clip_id': clip['id'], 'video_id': take['media_id'], 'starts_s': secs(at), 'length_s': secs(length),
                          'takes': len(clip['takes']), 'muted': clip['mute']})
            at += length
        sounds = [{'row': lane['kind'], 'sound_id': clip['media_id'], 'length_s': secs(clip['source_out'] - clip['source_in'])}
                  for lane in sequence.get('lanes', []) for clip in lane['clips']]
        return {'revision': stored['revision'], 'length_s': secs(at), 'canvas': sequence['canvas'], 'clips': clips, 'sounds': sounds,
                'open_in_editor': self.studio.link('/edit?project=' + _quote(film_id))}

    def get_timeline(self, film_id: str) -> dict:
        return self._timeline_view(film_id, self.studio.get(_film_path(film_id) + '/sequence'))

    def _commands(self, film_id: str, revision: int, commands: list, label: str) -> dict:
        return self.studio.post(_film_path(film_id) + '/sequence/commands',
                                {'base_revision': revision, 'request_id': uuid.uuid4().hex, 'label': label[:80], 'commands': commands})

    def add_to_timeline(self, film_id: str, video_id: str, position: Optional[int] = None) -> dict:
        items = self.studio.get(_film_path(film_id) + '/videos').get('items', [])
        item = next((entry for entry in items if entry['id'] == video_id and entry.get('kind') == 'video'), None)
        if item is None:
            raise ToolError(f'This film has no video {video_id!r}. list_videos shows what it has.')
        if item.get('status') != 'complete' or not item.get('duration_s'):
            raise ToolError(f'That video is not finished yet (status: {item.get("status")}). Call list_videos with wait_s.')
        stored = self.studio.get(_film_path(film_id) + '/sequence')
        sequence = stored['sequence']
        rate = sequence['rate']
        frames = max(1, math.floor(item['duration_s'] * rate['num'] / rate['den'] + 0.5))
        count = len(sequence['primary'])
        index = count if position is None else max(0, min(int(position), count))
        clip = {'id': uuid.uuid4().hex, 'takes': [{'media_id': video_id, 'source_in': 0, 'source_out': frames}], 'active': 0, 'mute': False, 'gain_db': 0}
        return self._timeline_view(film_id, self._commands(film_id, stored['revision'], [{'op': 'insert_clip', 'index': index, 'clip': clip}], 'Add clip (agent)'))

    def edit_timeline(self, film_id: str, commands: list, label: str = 'Edit (agent)') -> dict:
        if not isinstance(commands, list) or not commands:
            raise ToolError('Send at least one command.')
        stored = self.studio.get(_film_path(film_id) + '/sequence')
        return self._timeline_view(film_id, self._commands(film_id, stored['revision'], commands, label))

    def export_film(self, film_id: str) -> dict:
        job = self.studio.post(_film_path(film_id) + '/exports')
        return {'export_id': job['id'], 'status': job.get('status'), 'next': 'Call list_videos with wait_s; the finished export has a download url.'}


def _schema(properties: dict, required: tuple = ()) -> dict:
    return {'type': 'object', 'properties': properties, 'required': list(required), 'additionalProperties': False}


_FILM = {'film_id': {'type': 'string', 'description': 'The film, from create_film or list_films.'}}
_SHOT = {'shot_id': {'type': 'string', 'description': 'The shot, from get_film (for example sc1-sh2).'}}
_WAIT = {'wait_s': {'type': 'number', 'minimum': 0, 'maximum': MAX_WAIT_S,
                    'description': f'Wait up to this many seconds (at most {MAX_WAIT_S}) for work in progress to finish before answering.'}}
_MAX_COST = {'max_cost_usd': {'type': 'number', 'minimum': 0,
                              'description': 'The most this call may cost, in US dollars. Needed for anything not free; set it to what the user approved.'}}
_PROMPT = {'prompt': {'type': 'string', 'description': 'What to make. Left out, the shot’s own description is used.'}}
_VIDEO = {**_FILM, **_SHOT, **_PROMPT,
          'model': {'type': 'string', 'description': 'A video model id from list_models. Left out, the first one available.'},
          'duration_s': {'type': 'integer', 'minimum': 1, 'maximum': 60, 'description': 'Length in seconds. Left out, the shot’s planned length; the nearest length the model offers is used.'},
          'resolution': {'type': 'string', 'description': 'For example 720p. Must be one the model offers.'},
          'aspect_ratio': {'type': 'string', 'description': 'For example 16:9 or 9:16. Must be one the model offers.'},
          'audio': {'type': 'boolean', 'description': 'Make sound too, if the model can.'},
          'image_version_id': {'type': 'string', 'description': 'The picture to start from. Left out, the shot’s current image.'},
          'follow_animatic': {'type': 'boolean', 'description': (
              'Give the model this shot’s camera preview (from render_animatic) as a reference video so its camera follows it. '
              'The picture is then a look reference, not an exact first frame. Only models that accept a reference video; results vary by model.')}}
_IMAGE = {**_FILM, **_SHOT, **_PROMPT,
          'model': {'type': 'string', 'description': 'An image model id from list_models. Left out, a free offline placeholder is made.'}}

TOOLS: tuple[dict, ...] = (
    {'name': 'studio_status', 'description': 'What the studio has connected, and how much this server may still spend.',
     'inputSchema': _schema({}), 'annotations': {'readOnlyHint': True}},
    {'name': 'list_films', 'description': 'The films in the studio.', 'inputSchema': _schema({}), 'annotations': {'readOnlyHint': True}},
    {'name': 'create_film', 'description': 'Start a new film from an idea. The crew (director, writer, cinematographer) plans its scenes and shots in the background; this returns at once with the film_id.',
     'inputSchema': _schema({'concept': {'type': 'string', 'description': 'The idea for the film, in a sentence or a paragraph.'},
                             'genre': {'type': 'string'}, 'film_type': {'type': 'string', 'description': 'For example Short film, Trailer, Music video.'},
                             'language': {'type': 'string'},
                             'target_duration_s': {'type': 'number', 'exclusiveMinimum': 0, 'maximum': 3600, 'description': 'How long the whole film should run, in seconds.'},
                             'demo': {'type': 'boolean', 'description': 'Use the built-in demo story instead of a connected story provider. Free; ignores the concept.'}},
                            ('concept',))},
    {'name': 'get_film', 'description': 'A film’s title, planning progress, scenes and shots, with each shot’s current image and videos.',
     'inputSchema': _schema({**_FILM, **_WAIT}, ('film_id',)), 'annotations': {'readOnlyHint': True}},
    {'name': 'list_models', 'description': 'The image and video models this film can use.',
     'inputSchema': _schema({**_FILM, 'search': {'type': 'string', 'description': 'Only models whose name or id contains this.'}}, ('film_id',)),
     'annotations': {'readOnlyHint': True}},
    {'name': 'estimate_image', 'description': 'What a storyboard image for a shot would cost. Starts nothing.',
     'inputSchema': _schema(_IMAGE, ('film_id', 'shot_id')), 'annotations': {'readOnlyHint': True}},
    {'name': 'generate_image', 'description': 'Make the storyboard image for a shot; it becomes the shot’s current image. May cost money: estimate first and pass max_cost_usd.',
     'inputSchema': _schema({**_IMAGE, **_MAX_COST}, ('film_id', 'shot_id'))},
    {'name': 'estimate_video', 'description': 'What a video for a shot would cost, and the settings that would be used. Starts nothing.',
     'inputSchema': _schema(_VIDEO, ('film_id', 'shot_id')), 'annotations': {'readOnlyHint': True}},
    {'name': 'generate_video', 'description': 'Start generating a shot’s video from its image. Returns at once with a video_id; check it with list_videos. May cost money: estimate first and pass max_cost_usd.',
     'inputSchema': _schema({**_VIDEO, **_MAX_COST}, ('film_id', 'shot_id'))},
    {'name': 'list_videos', 'description': 'The film’s videos and exports with their status; finished ones have a url.',
     'inputSchema': _schema({**_FILM, **_WAIT}, ('film_id',)), 'annotations': {'readOnlyHint': True}},
    {'name': 'render_animatic', 'description': (
        'Render a grey-box camera preview of every shot with Blender, from the camera move, lens and framing the crew wrote. Free. '
        'It shows a stand-in figure and the camera, not the story’s action. Each result is a video of its shot; the studio plays them back to back. Needs Blender on the studio’s machine.'),
     'inputSchema': _schema({**_FILM, **_WAIT}, ('film_id',))},
    {'name': 'get_timeline', 'description': 'The film’s edit: its clips in order, its sounds and its length.',
     'inputSchema': _schema(_FILM, ('film_id',)), 'annotations': {'readOnlyHint': True}},
    {'name': 'add_to_timeline', 'description': 'Put a finished video into the film’s edit, at the end unless a position is given.',
     'inputSchema': _schema({**_FILM, 'video_id': {'type': 'string'},
                             'position': {'type': 'integer', 'minimum': 0, 'description': 'Where it goes: 0 is first. Left out, the end.'}}, ('film_id', 'video_id'))},
    {'name': 'edit_timeline', 'description': (
        'Change the edit with the studio’s own commands, applied in order as one undoable step. Each is an object with an "op" and its fields: '
        'remove_clip {clip_id}; move_clip {clip_id, index}; trim_clip {clip_id, source_in, source_out} (frames); '
        'split_clip {clip_id, frame, new_id}; select_take {clip_id, index}; set_clip_mute {clip_id, mute}; set_clip_gain {clip_id, gain_db}; '
        'set_canvas {aspect_ratio, fit, resolution}. The studio refuses a command it cannot apply and says why.'),
     'inputSchema': _schema({**_FILM, 'commands': {'type': 'array', 'minItems': 1, 'items': {'type': 'object'}}, 'label': {'type': 'string'}}, ('film_id', 'commands')),
     'annotations': {'destructiveHint': True}},
    {'name': 'export_film', 'description': 'Render the edit to one finished video file. Returns at once; list_videos shows the export and its download url when it is ready. Free.',
     'inputSchema': _schema(_FILM, ('film_id',))},
)
_TOOL_NAMES = {tool['name'] for tool in TOOLS}


# --- the protocol -------------------------------------------------------------------------


class Server:
    """JSON-RPC for the Model Context Protocol: initialize, ping, tools/list, tools/call."""

    def __init__(self, tools: Tools):
        self.tools = tools

    def handle(self, message: Any) -> Optional[dict]:
        """The response to one message, or None for a notification."""
        if not isinstance(message, dict) or message.get('jsonrpc') != '2.0' or not isinstance(message.get('method'), str):
            return _error(message.get('id') if isinstance(message, dict) else None, -32600, 'Not a JSON-RPC 2.0 request')
        if 'id' not in message:
            return None  # notifications (initialized, cancelled, ...) need no answer
        ident, method, params = message['id'], message['method'], message.get('params') or {}
        if method == 'initialize':
            asked = params.get('protocolVersion') if isinstance(params, dict) else None
            return _result(ident, {'protocolVersion': asked if asked in PROTOCOL_VERSIONS else PROTOCOL_VERSIONS[0],
                                   'capabilities': {'tools': {'listChanged': False}},
                                   'serverInfo': {'name': SERVER_NAME, 'title': 'MovieCrew', 'version': SERVER_VERSION},
                                   'instructions': INSTRUCTIONS})
        if method == 'ping':
            return _result(ident, {})
        if method == 'tools/list':
            return _result(ident, {'tools': list(TOOLS)})
        if method == 'tools/call':
            if not isinstance(params, dict) or params.get('name') not in _TOOL_NAMES:
                return _error(ident, -32602, f'Unknown tool: {params.get("name") if isinstance(params, dict) else None!r}')
            return _result(ident, self.call(params['name'], params.get('arguments') or {}))
        return _error(ident, -32601, f'Method not found: {method}')

    def call(self, name: str, arguments: Any) -> dict:
        tool = next(tool for tool in TOOLS if tool['name'] == name)
        try:
            if not isinstance(arguments, dict):
                raise ToolError('Arguments must be an object.')
            schema = tool['inputSchema']
            unknown = sorted(set(arguments) - set(schema['properties']))
            if unknown:
                raise ToolError(f'{name} does not take {", ".join(unknown)}. It takes: {", ".join(schema["properties"]) or "nothing"}.')
            missing = [key for key in schema['required'] if arguments.get(key) in (None, '')]
            if missing:
                raise ToolError(f'{name} needs {", ".join(missing)}.')
            for key, value in arguments.items():
                _check_type(name, key, value, schema['properties'][key].get('type'))
            result = getattr(self.tools, name)(**{key: value for key, value in arguments.items() if value is not None})
            return {'content': [{'type': 'text', 'text': json.dumps(result, indent=1, ensure_ascii=False)}], 'isError': False}
        except ToolError as exc:
            return {'content': [{'type': 'text', 'text': str(exc)}], 'isError': True}
        except Exception as exc:  # a bug here must not take the server down mid-conversation
            return {'content': [{'type': 'text', 'text': f'{name} failed unexpectedly: {type(exc).__name__}: {exc}'}], 'isError': True}


def _check_type(tool: str, key: str, value: Any, kind: Optional[str]) -> None:
    if value is None:
        return
    ok = {'string': isinstance(value, str), 'boolean': isinstance(value, bool),
          'number': isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value),
          'integer': isinstance(value, int) and not isinstance(value, bool),
          'array': isinstance(value, list), 'object': isinstance(value, dict)}.get(kind, True)
    if not ok:
        raise ToolError(f'{tool}: {key} must be a {kind}.')


def _result(ident: Any, result: dict) -> dict:
    return {'jsonrpc': '2.0', 'id': ident, 'result': result}


def _error(ident: Any, code: int, message: str) -> dict:
    return {'jsonrpc': '2.0', 'id': ident, 'error': {'code': code, 'message': message}}


def build(base_url: Optional[str] = None, transport: Optional[Transport] = None, budget: Optional[Budget] = None) -> Server:
    url = base_url or os.environ.get(URL_ENV) or DEFAULT_URL
    return Server(Tools(Studio(url, transport), budget or Budget.from_env()))


def serve_stdio(server: Server, stdin=None, stdout=None) -> None:
    """One JSON message per line in, one per line out; nothing else on stdout."""
    stdin, stdout = stdin or sys.stdin, stdout or sys.stdout
    for line in stdin:
        line = line.strip()
        if not line:
            continue
        try:
            message = json.loads(line)
        except ValueError:
            responses: Any = _error(None, -32700, 'Parse error')
        else:
            if isinstance(message, list):  # a batch, from older clients
                responses = [answer for answer in map(server.handle, message) if answer is not None] or None
            else:
                responses = server.handle(message)
        if responses is not None:
            stdout.write(json.dumps(responses, ensure_ascii=False) + '\n')
            stdout.flush()


def main(argv: Optional[list[str]] = None) -> int:
    import argparse
    parser = argparse.ArgumentParser(prog='python -m moviecrew.mcp_server', description='MovieCrew as an MCP server over stdio.')
    parser.add_argument('--url', help=f'The running studio (default: ${URL_ENV} or {DEFAULT_URL})')
    args = parser.parse_args(argv)
    serve_stdio(build(args.url))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
