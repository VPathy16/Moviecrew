"""Previz clips: a camera angle and move, rendered by Blender as a film video item.

A request names a camera angle (from `moviecrew.angles`, or as numbers) and a
move, speed, shot size, lens, duration and aspect ratio. All of it is
validated here and turned into a `CameraBlocking` on the server; Blender only
ever sees the numbers (see `moviecrew.previz`).

The result is an ordinary ``kind: 'video'`` media item, tagged ``previz:
true`` and ``backend: 'previz'``, that moves ``queued`` -> ``running`` ->
``complete`` or ``failed``. Once complete it is measured with `probe` exactly
like an uploaded clip, so listings, playback, sequences and editing proxies
treat it like any other video. Renders run on a daemon thread, one per item,
behind a `_spawn` seam tests replace, as in `proxy.py`.
"""
from __future__ import annotations

import asyncio
import json
import logging
import hashlib
import threading
import time
import uuid
from types import SimpleNamespace
from typing import Literal, Optional

from fastapi import APIRouter, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from ..angles import catalogue, get_angle
from ..blocking import FRAMING_DISTANCE_M, MOVE_KINDS, SPEED_SCALE, CameraBlocking, block_camera, block_shot
from ..previz import BLENDER_ENV, PrevizError, find_blender, render_previz
from .film_workflow import PREVIZ_BACKEND, PREVIZ_INTERRUPTED, db, folder, get, init, items, probe, public, put, session

router = APIRouter()
log = logging.getLogger(__name__)

FPS = 24
# 480p previz: fast to render, and plenty to judge an angle by.
SIZES = {'16:9': (854, 480), '9:16': (480, 854), '1:1': (480, 480)}
SPEEDS = {'slow': SPEED_SCALE['slow'], 'normal': SPEED_SCALE[''], 'fast': SPEED_SCALE['fast']}
FRAMINGS = dict(FRAMING_DISTANCE_M)
# Where the camera aims, by shot size, in metres above the ground. The
# stand-in figure (previz_scene.py) is 1.7 m tall with its eyes at about 1.57
# m. Aiming at the top of the head (block_shot's default of 1.7) would leave
# the upper half of every frame empty, and a previz is copied as a camera
# reference, so the aim follows what each size is meant to frame: the eyes in
# a close-up, between eyes and chest in a medium close-up, the chest in a
# medium, the waist in a medium wide, the middle of the body in a wide.
AIM_HEIGHT_M = {
    'extreme close-up': 1.57, 'extreme closeup': 1.57,
    'close-up': 1.57, 'closeup': 1.57,
    'medium close-up': 1.45, 'medium closeup': 1.45,
    'medium': 1.25,
    'medium wide': 1.0,
    'wide': 0.85, 'extreme wide': 0.85, 'establishing': 0.85,
}
MIN_DURATION_S, MAX_DURATION_S = 1, 15
RENDER_TIMEOUT_S = 300
MODEL = 'Blender previz'
BACKEND = PREVIZ_BACKEND
# Statuses a render can still be in. Any of these on an item this process is
# not rendering means the app stopped mid-render (see `_settle`).
_UNFINISHED = {'queued', 'running', 'waiting'}

_lock = threading.Lock()
_rendering: set[str] = set()


class PrevizRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')

    request_id: uuid.UUID
    angle: Optional[str] = Field(default=None, max_length=64)
    # strict: a number must be a JSON number, never a string or a boolean.
    azimuth_deg: Optional[float] = Field(default=None, ge=0, lt=360, allow_inf_nan=False, strict=True)
    elevation_deg: Optional[float] = Field(default=None, ge=-90, le=90, allow_inf_nan=False, strict=True)
    move: Literal[MOVE_KINDS] = 'static'
    speed: Literal['slow', 'normal', 'fast'] = 'normal'
    framing: Literal[tuple(FRAMINGS)] = 'medium'
    lens_mm: float = Field(default=50.0, ge=8, le=300, allow_inf_nan=False, strict=True)
    duration_s: float = Field(default=3.0, ge=MIN_DURATION_S, le=MAX_DURATION_S, allow_inf_nan=False, strict=True)
    aspect_ratio: Literal['16:9', '9:16', '1:1'] = '16:9'
    shot_id: Optional[str] = Field(default=None, min_length=1, max_length=200)

    @model_validator(mode='after')
    def _one_way_to_name_the_angle(self):
        if self.angle is not None:
            if self.azimuth_deg is not None or self.elevation_deg is not None:
                raise ValueError('Name either an angle or azimuth_deg/elevation_deg, not both')
            get_angle(self.angle)  # ValueError listing the valid ids
        elif self.azimuth_deg is None:
            raise ValueError('Name an angle, or give azimuth_deg (and optionally elevation_deg)')
        return self


def blocking_for(req: PrevizRequest) -> CameraBlocking:
    """The request as camera numbers: no words from it go any further."""
    if req.angle is not None:
        angle = get_angle(req.angle)
        azimuth, elevation = angle.azimuth_deg, angle.elevation_deg
    else:
        azimuth, elevation = req.azimuth_deg, req.elevation_deg
    return block_camera(req.move, duration_s=req.duration_s, speed=SPEEDS[req.speed],
                        distance_m=FRAMINGS[req.framing], lens_mm=req.lens_mm,
                        azimuth_deg=azimuth, elevation_deg=elevation, fps=FPS,
                        subject_height_m=AIM_HEIGHT_M[req.framing])


def _existing(project, item_id):
    try:
        return get(project, item_id)
    except HTTPException:
        return None


def _settle(item):
    """Mark a previz this process is not rendering, but which never finished, as failed.

    Renders are not resumed after a restart: the item says so and a new
    request renders it again. Call with `_lock` held.
    """
    if item.get('status') in _UNFINISHED and item['id'] not in _rendering:
        item.update(status='failed', error=PREVIZ_INTERRUPTED)
        put(item)
    return item


@router.get('/api/angles')
def angles():
    return {'angles': catalogue()}


@router.post('/api/projects/{project}/previz')
async def create_previz(project: str, request: Request):
    """Queue a previz render; 422 for an invalid body, 503 without Blender.

    The body is parsed here rather than by the framework so that NaN and
    Infinity, which Python's JSON reader accepts, are refused as the invalid
    JSON they are (otherwise the 422 describing them cannot be serialised).
    """
    def refuse(constant):
        raise ValueError(f'{constant} is not a JSON number')
    try:
        data = json.loads(await request.body(), parse_constant=refuse)
    except ValueError as exc:
        raise RequestValidationError([{'type': 'json_invalid', 'loc': ('body',), 'msg': str(exc)}]) from exc
    try:
        req = PrevizRequest.model_validate(data)
    except ValidationError as exc:
        raise RequestValidationError(exc.errors(include_url=False)) from exc
    return await asyncio.to_thread(_create, project, req)


def _create(project, req):
    s = session(project)
    if req.shot_id is not None and not any(shot.id == req.shot_id for scene in s.project.scenes for shot in scene.shots):
        raise HTTPException(404, 'Shot not found in this film')
    init()
    item_id = str(req.request_id)
    with _lock:
        existing = _existing(project, item_id)
        if existing is not None:
            if not existing.get('previz'):
                raise HTTPException(409, 'This request ID has already been used')
            return public(_settle(existing))
        blender = find_blender()
        if not blender:
            raise HTTPException(503, f'Previz needs Blender. Install Blender, or set {BLENDER_ENV} '
                                     'to the Blender executable, then try again.')
        blocking = blocking_for(req)
        width, height = SIZES[req.aspect_ratio]
        item = {'id': item_id, 'project': project, 'kind': 'video', 'status': 'queued',
                'shot_id': req.shot_id, 'duration_s': blocking.frame_count / blocking.fps,
                'width': width, 'height': height, 'created': time.time(),
                'model': MODEL, 'backend': BACKEND, 'offline': False, 'previz': True, 'error': None,
                'camera': {'angle': req.angle, 'azimuth_deg': blocking.azimuth_deg,
                           'elevation_deg': blocking.elevation_deg, 'move': blocking.move,
                           'speed': req.speed, 'framing': req.framing, 'distance_m': FRAMINGS[req.framing],
                           'aim_height_m': AIM_HEIGHT_M[req.framing],
                           'lens_mm': blocking.focal_length_mm, 'duration_s': blocking.frame_count / blocking.fps,
                           'fps': blocking.fps, 'notes': list(blocking.notes)}}
        # Reserve the id atomically; one owned by another film cannot be overwritten.
        with db() as conn:
            try:
                conn.execute('INSERT INTO film_items VALUES (?,?,?,?)', (item_id, project, 'video', json.dumps(item)))
            except Exception as exc:
                raise HTTPException(409, 'This request ID has already been used') from exc
        _rendering.add(item_id)
    _spawn(_work, project, item_id, blocking, width, height, blender)
    return public(item)


@router.get('/api/projects/{project}/previz/{item_id}')
def read_previz(project: str, item_id: str):
    session(project)
    item = get(project, item_id)
    if not item.get('previz'):
        raise HTTPException(404, 'Previz not found in this film')
    with _lock:
        return public(_settle(item))


def _spawn(target, *args):
    threading.Thread(target=target, args=args, daemon=True).start()


def _work(project, item_id, blocking, width, height, blender):
    item = None
    try:
        item = get(project, item_id)
        item['status'] = 'running'
        put(item)
        output = folder(project) / f'{item_id}.mp4'
        render_previz(blocking, output, width=width, height=height, blender=blender, timeout=RENDER_TIMEOUT_S)
        duration, has_audio, measured_width, measured_height = probe(output)
        item.update(status='complete', path=str(output), duration_s=duration, width=measured_width,
                    height=measured_height, has_audio=has_audio, error=None)
        put(item)
    except Exception as exc:
        if isinstance(exc, (PrevizError, ValueError)):
            message = str(exc)
        else:
            log.exception('previz render failed for %s', item_id)
            message = 'The previz could not be rendered.'
        if item is not None:
            item.update(status='failed', error=message)
            put(item)
    finally:
        with _lock:
            _rendering.discard(item_id)


# --- the animatic: every shot's written camera, rendered as previz --------------------

# Blender renders at once. More would make a laptop unusable for the minute it takes.
_ANIMATIC_SLOTS = threading.BoundedSemaphore(2)
MAX_ANIMATIC_SHOTS = 200


class AnimaticRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')

    shot_ids: Optional[list[str]] = Field(default=None, max_length=MAX_ANIMATIC_SHOTS)
    aspect_ratio: Literal['16:9', '9:16', '1:1'] = '16:9'


def aim_height(framing):
    """Where the camera aims for a shot's written framing: the shot size it names, else a medium's chest."""
    text = (framing or '').lower()
    return next((AIM_HEIGHT_M[phrase] for phrase, _ in FRAMING_DISTANCE_M if phrase in text), AIM_HEIGHT_M['medium'])


def _signature(shot, aspect_ratio):
    """What the previz of a shot depends on; a shot whose camera is rewritten gets a new one."""
    # 'aim-2': the aim follows the shot size, so previews rendered aiming at the top of the head are redone.
    written = json.dumps([shot.camera_move, shot.lens, shot.framing, float(shot.duration_s or 0), aspect_ratio, 'aim-2'])
    return hashlib.sha256(written.encode()).hexdigest()[:16]


def _work_animatic(*args):
    with _ANIMATIC_SLOTS:
        _work(*args)


@router.post('/api/projects/{project}/animatic')
def create_animatic(project: str, req: AnimaticRequest):
    """Queue a previz for each shot from its written camera move, lens and framing.

    A shot that already has an up-to-date previz (finished or on its way) is
    not rendered again, so asking twice is cheap and asking after rewriting
    one shot's camera renders only that shot. Answers with every shot in film
    order and the item to play for it. 503 without Blender.
    """
    s = session(project)
    shots = [shot for scene in s.project.scenes for shot in scene.shots]
    if req.shot_ids is not None:
        known = {shot.id for shot in shots}
        missing = [shot_id for shot_id in req.shot_ids if shot_id not in known]
        if missing:
            raise HTTPException(404, f'Shot not found in this film: {missing[0]}')
        shots = [shot for shot in shots if shot.id in set(req.shot_ids)]
    if not shots:
        raise HTTPException(409, 'This film has no shots yet. Wait for the crew to finish planning.')
    if len(shots) > MAX_ANIMATIC_SHOTS:
        raise HTTPException(400, f'An animatic covers at most {MAX_ANIMATIC_SHOTS} shots at a time')
    init()
    width, height = SIZES[req.aspect_ratio]
    result, started = [], []
    with _lock:
        current = {}
        for item in items(project):
            mark = item.get('animatic')
            if item.get('previz') and mark and _settle(item).get('status') in ('queued', 'running', 'complete'):
                current.setdefault((item.get('shot_id'), mark), item)
        blender = None
        for shot in shots:
            mark = _signature(shot, req.aspect_ratio)
            item = current.get((shot.id, mark))
            if item is None:
                blender = blender or find_blender()
                if not blender:
                    raise HTTPException(503, f'The animatic needs Blender. Install Blender, or set {BLENDER_ENV} '
                                             'to the Blender executable, then try again.')
                seconds = min(MAX_DURATION_S, max(MIN_DURATION_S, float(shot.duration_s or 0) or 3.0))
                blocking = block_shot(SimpleNamespace(id=shot.id, duration_s=seconds, camera_move=shot.camera_move,
                                                      lens=shot.lens, framing=shot.framing), fps=FPS,
                                      subject_height_m=aim_height(shot.framing))
                item_id = str(uuid.uuid4())
                item = {'id': item_id, 'project': project, 'kind': 'video', 'status': 'queued', 'shot_id': shot.id,
                        'duration_s': blocking.frame_count / blocking.fps, 'width': width, 'height': height,
                        'created': time.time(), 'model': MODEL, 'backend': BACKEND, 'offline': False, 'previz': True,
                        'animatic': mark, 'error': None,
                        'camera': {'angle': None, 'azimuth_deg': blocking.azimuth_deg, 'elevation_deg': blocking.elevation_deg,
                                   'move': blocking.move, 'lens_mm': blocking.focal_length_mm,
                                   'duration_s': blocking.frame_count / blocking.fps, 'fps': blocking.fps,
                                   'written': {'camera_move': shot.camera_move, 'lens': shot.lens, 'framing': shot.framing},
                                   'notes': list(blocking.notes)}}
                put(item)
                _rendering.add(item_id)
                started.append((project, item_id, blocking, width, height, blender))
            result.append({'shot_id': shot.id, 'description': shot.description, 'planned_duration_s': shot.duration_s,
                           'item': public(item)})
    for args in started:
        _spawn(_work_animatic, *args)
    return {'shots': result, 'started': len(started)}
