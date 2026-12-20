"""Logline to film: one approval, then the crew makes the whole film.

The person types a logline and picks a pipeline, length, video model and a
spend cap. The crew plans the film exactly as a normal project does (the
same `POST /api/plan` job). The plan card shows the timed shots, how many
images and clips the run will make, and what that should cost. After the
person approves it, a background run walks the stages a person would
otherwise click through by hand, each through the code that already serves
those buttons:

1. cast, location and prop sheets (one image each), approved and applied
   to the shots;
2. a start frame per shot, skipped when the video model takes character
   references, because the sheets then travel with the clip instead;
3. one clip per shot, a few at a time, retried once;
4. the clips (and an uploaded music track, if one was chosen) laid on the
   editor's timeline in plan order;
5. the existing export.

Everything lands in the ordinary project, so the person can open any stage
and take over. The run's own state is a small JSON file in the film's
folder; it survives a restart, and Resume picks up where the run stopped,
reusing every sheet, frame and clip already made.

Money: every paid image and clip is priced before it is queued, and the run
pauses rather than queue one that would take spending past the cap. A clip
model whose price the catalogue cannot state is refused at the start, for
the same reason.
"""
from __future__ import annotations

import json
import threading
import time
import uuid
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field

from .. import formats
from ..render import ShotSpec

router = APIRouter()

STATE_FILE = 'autofilm.json'
# Clips rendering at once. Providers queue more anyway; a few keeps the run
# view readable and stops one bad prompt from failing a whole batch.
PARALLEL_CLIPS = 3
POLL_SECONDS = 2.0
# Errs high: a retry in roughly one clip of seven.
RETRY_BUFFER = 0.15
MUSIC_GAIN_DB = -14.0

_threads: dict[str, threading.Thread] = {}
_pause: set[str] = set()
_lock = threading.Lock()


class Paused(Exception):
    """The run stopped on purpose: the person paused it, or the cap was reached."""


def _session(project):
    from .app import _session_or_error
    value, error = _session_or_error(project)
    if error:
        raise HTTPException(404, 'Film not found')
    return value


def _path(s) -> Path:
    return Path(s.session_dir) / STATE_FILE


def read_state(s) -> Optional[dict]:
    try:
        return json.loads(_path(s).read_text())
    except (OSError, ValueError):
        return None


def write_state(s, state):
    path = _path(s)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps(state))
    temporary.replace(path)


def log(s, state, text):
    state.setdefault('log', []).append({'t': time.time(), 'text': text})
    state['log'] = state['log'][-200:]
    write_state(s, state)


# --------------------------------------------------------------------------
# The plan card


def ordered_shots(s):
    """Shots in the editor's order when the plan has one, else scene order."""
    shots = [shot for scene in s.project.scenes for shot in scene.shots]
    order = list(getattr(s.project.render_plan, 'order', None) or [])
    if order and set(order) >= {shot.id for shot in shots}:
        by_id = {shot.id: shot for shot in shots}
        return [by_id[i] for i in order if i in by_id]
    return shots


def intent_for(s, shot_id):
    return next((i for i in s.project.render_plan.intents if i.shot_id == shot_id), None)


def video_prompt(s, shot):
    intent = intent_for(s, shot.id)
    return (intent.description if intent and intent.description.strip() else shot.description).strip()


def image_prompt(s, shot):
    from ..studio import _motion_to_still_prompt
    draft = s.draft_prompts.get(shot.id, '').strip()
    if draft:
        return draft
    if shot.image_prompt.strip():
        return shot.image_prompt.strip()
    return _motion_to_still_prompt(video_prompt(s, shot)) or shot.description


def character_mode(model):
    from .film_workflow import CHARACTER_VIDEO_MODELS
    return model in CHARACTER_VIDEO_MODELS


def _client():
    from .app import _render_client
    client, error = _render_client()
    if error:
        raise HTTPException(503, 'Your video connection needs attention in Settings')
    return client


def fit_clip(client, model, seconds, aspect_ratio, resolution):
    """Duration, aspect and resolution this model will accept, nearest to the plan's."""
    caps = client.capabilities(model)
    duration = max(1, caps.clamp_duration(seconds))
    ratios = caps.supported_aspect_ratios or ('16:9',)
    resolutions = caps.supported_resolutions or ('720p',)
    ratio = aspect_ratio if aspect_ratio in ratios else ratios[0]
    res = resolution if resolution in resolutions else (
        '720p' if '720p' in resolutions else resolutions[0])
    return duration, ratio, res, caps.supports_audio


def clip_price(client, model, seconds, aspect_ratio, resolution, references=0, frame=False):
    duration, ratio, res, audio = fit_clip(client, model, seconds, aspect_ratio, resolution)
    spec = ShotSpec(shot_id='estimate', prompt='estimate', duration_s=duration, aspect_ratio=ratio,
                    resolution=res, reference_images=['ref'] * references,
                    first_frame='frame' if frame else None, generate_audio=audio)
    return client.estimate_cost(spec, model=model)


def image_price(model, references=0):
    if model == 'offline':
        return 0.0
    from .. import image_studio
    try:
        endpoint = image_studio.choose_endpoint(image_studio.endpoints(model), {}, bool(references))
        return image_studio.estimate_cost(endpoint, references, 1)
    except Exception:
        return None


def shot_references(s, shot_id):
    """Sheet reference ids for a shot, the same ones its image settings use."""
    return list(s.image_settings.get(shot_id, {}).get('reference_ids', []))


def plan_card(s, state):
    """The approval card: title, style, timed shots, counts and price."""
    progress = s.plan_progress
    card = {'status': progress.status, 'stage': progress.stage, 'error': progress.error,
            'shot_count': progress.shot_count, 'prompts_completed': progress.prompts_completed}
    if progress.status != 'complete':
        return card
    from .world import initialize_sheets
    with s.plan_lock:
        initialize_sheets(s)
        sheets = [x for x in s.world_sheets.values()]
    shots, start = [], 0.0
    for shot in ordered_shots(s):
        shots.append({'id': shot.id, 'start': round(start, 1), 'end': round(start + shot.duration_s, 1),
                      'description': shot.description, 'action': shot.action})
        start += shot.duration_s
    bible = s.project.bible
    model, image_model = state['video_model'], state['image_model']
    use_characters = character_mode(model)
    new_sheets = [x for x in sheets if not x['reference_ids']]
    frames = 0 if use_characters else len(shots)
    card.update(title=s.project.title, logline=s.project.logline, length_s=round(start, 1),
                aspect_ratio=state['aspect_ratio'],
                style=[x for x in (bible.style, bible.palette, bible.mood) if x],
                cast=[{'name': x['name'], 'kind': x['kind']} for x in sheets],
                shots=shots, images=len(new_sheets) + frames, clips=len(shots),
                clip_mode='character references' if use_characters else 'start frames')
    estimate = {'unknown': []}
    try:
        client = _client()
        per_clip = [clip_price(client, model, shot['end'] - shot['start'], state['aspect_ratio'],
                               state['resolution'], references=2 if use_characters else 0,
                               frame=not use_characters) for shot in shots]
    except HTTPException:
        per_clip = [None]
    if any(p is None for p in per_clip):
        estimate['unknown'].append('clips')
        clips_usd = None
    else:
        clips_usd = sum(per_clip)
    one_image = image_price(image_model)
    if one_image is None:
        estimate['unknown'].append('images')
        images_usd = None
    else:
        images_usd = one_image * (len(new_sheets) + frames)
    known = (clips_usd or 0.0) + (images_usd or 0.0)
    estimate.update(clips_usd=clips_usd, images_usd=images_usd,
                    low_usd=round(known, 2), high_usd=round(known * (1 + RETRY_BUFFER), 2))
    card['estimate'] = estimate
    return card


def public(s, state):
    alive = state['project'] in _threads and _threads[state['project']].is_alive()
    result = {k: v for k, v in state.items() if k not in ('frames', 'clip_tries')}
    if state['stage'] == 'running' and not alive:
        result['stage'] = 'interrupted'
    result['plan'] = plan_card(s, state)
    result['clips'] = {shot: _clip_status(state['project'], item) for shot, item in state.get('clips', {}).items()}
    return result


def _clip_status(project, item_id):
    from .film_workflow import get
    try:
        item = get(project, item_id)
    except HTTPException:
        return {'id': item_id, 'status': 'missing'}
    return {'id': item_id, 'status': item.get('status'), 'error': item.get('error')}


# --------------------------------------------------------------------------
# HTTP


class StartRequest(BaseModel):
    logline: str = Field(min_length=3, max_length=2000)
    flow: str = Field(default='short_film', max_length=40)
    length_s: int = Field(default=60, ge=10, le=600)
    video_model: str = Field(min_length=1, max_length=200)
    image_model: str = Field(default='offline', max_length=200)
    cap_usd: float = Field(default=10.0, gt=0, le=1000)
    resolution: str = Field(default='720p', max_length=20)
    backend: str = ''


class RunRequest(BaseModel):
    mode: str = Field(default='full', pattern='^(full|references)$')
    video_model: Optional[str] = Field(default=None, max_length=200)
    cap_usd: Optional[float] = Field(default=None, gt=0, le=1000)
    music_id: str = Field(default='', max_length=64)


@router.get('/autofilm')
def autofilm_page():
    return FileResponse(Path(__file__).parent / 'static' / 'autofilm.html', headers={'Cache-Control': 'no-cache'})


@router.post('/api/autofilm')
def start(req: StartRequest):
    from .app import PlanRequest, plan
    if req.flow not in formats.FLOWS:
        raise HTTPException(400, 'Choose a pipeline')
    flow = formats.get(req.flow)
    result = plan(PlanRequest(concept=req.logline.strip(), flow=req.flow, backend=req.backend,
                              target_duration_s=float(req.length_s)))
    if isinstance(result, JSONResponse):
        return result
    s = _session(result['session_id'])
    state = {'project': s.session_id, 'logline': req.logline.strip(), 'flow': req.flow,
             'length_s': req.length_s, 'aspect_ratio': flow.aspect_ratio or '16:9',
             'video_model': req.video_model, 'image_model': req.image_model, 'cap_usd': req.cap_usd,
             'resolution': req.resolution, 'stage': 'planning', 'mode': None, 'spent_usd': 0.0,
             'log': [], 'frames': {}, 'clips': {}, 'clip_tries': {}, 'music_id': '', 'export_id': '',
             'error': None, 'created': time.time()}
    write_state(s, state)
    return {'project': s.session_id}


@router.get('/api/projects/{project}/autofilm')
def read(project: str):
    s = _session(project)
    state = read_state(s)
    if state is None:
        raise HTTPException(404, 'This film was not started from a logline')
    if state['stage'] == 'planning' and s.plan_progress.status == 'complete':
        state['stage'] = 'plan_ready'
        write_state(s, state)
    elif state['stage'] == 'planning' and s.plan_progress.status == 'failed':
        state.update(stage='failed', error=s.plan_progress.error or 'Planning failed')
        write_state(s, state)
    return public(s, state)


@router.post('/api/projects/{project}/autofilm/run')
def run(project: str, req: RunRequest):
    s = _session(project)
    state = read_state(s)
    if state is None:
        raise HTTPException(404, 'This film was not started from a logline')
    if s.plan_progress.status != 'complete':
        raise HTTPException(409, 'Wait for the plan to finish')
    with _lock:
        thread = _threads.get(project)
        if thread and thread.is_alive():
            raise HTTPException(409, 'This film is already being made')
        if req.video_model:
            state['video_model'] = req.video_model
        if req.cap_usd:
            state['cap_usd'] = req.cap_usd
        if req.music_id:
            _check_music(project, req.music_id)
            state['music_id'] = req.music_id
        if req.mode == 'full':
            client = _client()
            if state['video_model'] not in {m['id'] for m in client.models()}:
                raise HTTPException(400, 'Choose an available video model')
            shot = ordered_shots(s)[0]
            if clip_price(client, state['video_model'], shot.duration_s, state['aspect_ratio'],
                          state['resolution']) is None:
                raise HTTPException(400, 'This video model does not publish a per-second price, so the '
                                         'spend cap cannot protect you. Choose another model.')
        state.update(stage='running', mode=req.mode, error=None)
        write_state(s, state)
        _pause.discard(project)
        thread = threading.Thread(target=work, args=(project,), daemon=True)
        _threads[project] = thread
        thread.start()
    return public(s, state)


@router.post('/api/projects/{project}/autofilm/pause')
def pause(project: str):
    s = _session(project)
    if read_state(s) is None:
        raise HTTPException(404, 'This film was not started from a logline')
    _pause.add(project)
    return {'pausing': True}


def _check_music(project, music_id):
    from .film_workflow import get
    item = get(project, music_id)
    if item.get('kind') != 'audio' or item.get('status') != 'complete':
        raise HTTPException(400, 'Choose a finished music upload from this film')


# --------------------------------------------------------------------------
# The run


def work(project):
    s = _session(project)
    state = read_state(s)
    try:
        sheets(s, state)
        if state['mode'] == 'references':
            state['stage'] = 'references_ready'
            log(s, state, 'Cast and places are ready. Check them, then generate the film.')
            return
        frames(s, state)
        clips(s, state)
        timeline(s, state)
        export(s, state)
        state['stage'] = 'done'
        log(s, state, 'Your film is ready.')
    except Paused as stop:
        state['stage'] = 'paused'
        state['error'] = str(stop) or None
        log(s, state, str(stop) or 'Paused.')
    except Exception as exc:  # reported on the run view, never raised into a dead thread
        state['stage'] = 'failed'
        state['error'] = _message(exc)
        log(s, state, 'Stopped: ' + state['error'])
    finally:
        write_state(s, state)
        with _lock:
            if _threads.get(project) is threading.current_thread():
                _threads.pop(project, None)


def _message(exc):
    if isinstance(exc, HTTPException):
        return str(exc.detail)
    return str(exc) or type(exc).__name__


def _step(s, state, name):
    if state['project'] in _pause:
        _pause.discard(state['project'])
        raise Paused('Paused. Press Resume to carry on from here.')
    state['step'] = name
    write_state(s, state)


def spend(s, state, price, what):
    """Reserve money for one paid job, or pause when it would pass the cap."""
    price = price or 0.0
    if state['spent_usd'] + price > state['cap_usd'] + 1e-9:
        raise Paused(f'Spending cap reached: {what} would take spending to '
                     f'${state["spent_usd"] + price:.2f}, over your ${state["cap_usd"]:.2f} cap. '
                     'Raise the cap and press Resume.')
    state['spent_usd'] = round(state['spent_usd'] + price, 4)
    write_state(s, state)


def sheets(s, state):
    from .world import (Approval, ApplyWorld, SheetImage, apply_to_shots, approve,
                        generate_sheet_image, initialize_sheets)
    _step(s, state, 'sheets')
    project = state['project']
    with s.plan_lock:
        initialize_sheets(s)
        keys = list(s.world_sheets)
    made = 0
    for key in keys:
        _step(s, state, 'sheets')
        sheet = s.world_sheets[key]
        if not sheet['reference_ids']:
            spend(s, state, image_price(state['image_model']), 'the sheet for ' + sheet['name'])
            log(s, state, f'Drawing {sheet["name"]}')
            generate_sheet_image(project, key, SheetImage(version=sheet['version'], model=state['image_model']))
            made += 1
        sheet = s.world_sheets[key]
        if sheet['approved_version'] != sheet['version']:
            approve(project, key, Approval(version=sheet['version']))
    shot_ids = [shot.id for shot in ordered_shots(s)]
    if keys and shot_ids:
        apply_to_shots(project, ApplyWorld(shot_ids=shot_ids))
    log(s, state, f'Cast and places ready ({len(keys)} sheets, {made} drawn).')


def frames(s, state):
    """A start frame per shot, unless the clips use character references."""
    from .app import ImageSettingsRequest, generate_shot_images
    if character_mode(state['video_model']):
        return
    for shot in ordered_shots(s):
        _step(s, state, 'frames')
        version = state['frames'].get(shot.id)
        if version and any(v.version_id == version and v.status == 'ok' for v in s.versions):
            continue
        spend(s, state, image_price(state['image_model'], len(shot_references(s, shot.id))),
              'a start frame')
        log(s, state, 'Drawing the start frame for ' + shot.id)
        result = generate_shot_images(s.session_id, shot.id, ImageSettingsRequest(
            model=state['image_model'], prompt=image_prompt(s, shot), shot_id=shot.id,
            reference_ids=shot_references(s, shot.id)))
        if isinstance(result, JSONResponse):
            raise RuntimeError(json.loads(result.body).get('error') or 'A start frame failed')
        frame = next((v for v in reversed(s.versions) if v.shot_id == shot.id and v.status == 'ok'), None)
        if frame is None:
            raise RuntimeError('The start frame for ' + shot.id + ' failed. Try another image model.')
        state['frames'][shot.id] = frame.version_id
        write_state(s, state)


def submit_clip(s, state, client, shot):
    from .film_workflow import VideoRequest, create_video
    model = state['video_model']
    duration, ratio, res, audio = fit_clip(client, model, shot.duration_s, state['aspect_ratio'], state['resolution'])
    refs = shot_references(s, shot.id)
    if character_mode(model) and refs:
        caps = client.capabilities(model)
        refs = refs if caps.max_image_references is None else refs[:caps.max_image_references]
        mode, frame_id = 'character', ''
    elif character_mode(model):
        mode, frame_id, refs = 'text', '', []
    else:
        mode, frame_id, refs = 'shot', state['frames'][shot.id], []
    price = clip_price(client, model, shot.duration_s, state['aspect_ratio'], state['resolution'],
                       references=len(refs), frame=mode == 'shot')
    spend(s, state, price, 'the clip for ' + shot.id)
    request = VideoRequest(request_id=uuid.uuid4(), shot_id=shot.id, frame_id=frame_id, reference_mode=mode,
                           reference_ids=refs, prompt=video_prompt(s, shot), model=model, duration_s=duration,
                           aspect_ratio=ratio, resolution=res, audio=audio)
    item = create_video(state['project'], request)
    state['clips'][shot.id] = item['id']
    state['clip_tries'][shot.id] = state['clip_tries'].get(shot.id, 0) + 1
    log(s, state, f'Rendering {shot.id} ({duration} s)')


def clips(s, state):
    from .film_workflow import TERMINAL, get
    client = _client()
    shots = ordered_shots(s)
    while True:
        _step(s, state, 'clips')
        waiting, running, failed = [], 0, []
        for shot in shots:
            item_id = state['clips'].get(shot.id)
            item = None
            if item_id:
                try:
                    item = get(state['project'], item_id)
                except HTTPException:
                    item = None
            if item is None:
                waiting.append(shot)
            elif item['status'] == 'complete':
                continue
            elif item['status'] in TERMINAL:
                if state['clip_tries'].get(shot.id, 0) < 2 and item['status'] == 'failed':
                    log(s, state, f'{shot.id} failed ({item.get("error") or "no reason given"}); trying again')
                    waiting.append(shot)
                else:
                    failed.append((shot, item))
            else:
                running += 1
        if failed:
            shot, item = failed[0]
            raise RuntimeError(f'The clip for {shot.id} failed twice: {item.get("error") or "no reason given"}. '
                               'Open the film to regenerate it, or press Resume to try again.')
        if not waiting and not running:
            break
        for shot in waiting[:max(0, PARALLEL_CLIPS - running)]:
            submit_clip(s, state, client, shot)
        time.sleep(POLL_SECONDS)
    state['clip_tries'] = {}
    log(s, state, f'All {len(shots)} clips are made.')


def timeline(s, state):
    """Lay the clips (and music) on the editor's timeline in plan order."""
    from ..sequence import Canvas, Clip, Lane, LaneClip, Sequence, Take
    from .film_workflow import get
    from .proxy import proxy_frame_count
    from .sequences import Conflict, commit, current, media_problems
    _step(s, state, 'timeline')
    base = current(state['project'])
    rate = base.sequence.rate
    primary = []
    for shot in ordered_shots(s):
        item = get(state['project'], state['clips'][shot.id])
        available = proxy_frame_count(item['duration_s'], rate.num, rate.den)
        wanted = max(1, rate.to_frames(shot.duration_s))
        primary.append(Clip(id='af-' + uuid.uuid4().hex[:12],
                            takes=(Take(item['id'], 0, max(1, min(available, wanted))),)))
    lanes = ()
    if state.get('music_id'):
        music = get(state['project'], state['music_id'])
        total = sum(c.length for c in primary)
        length = min(total, proxy_frame_count(music['duration_s'], rate.num, rate.den))
        fade = min(rate.to_frames(2), length // 3)
        lanes = (Lane(id='af-music', kind='music', name='Music', clips=(
            LaneClip(id='af-music-1', media_id=music['id'], source_in=0, source_out=length,
                     gain_db=MUSIC_GAIN_DB, fade_in=min(rate.to_frames(1), length // 3), fade_out=fade),)),)
    from ..sequence import ASPECT_RATIOS, RESOLUTIONS
    canvas = Canvas(aspect_ratio=state['aspect_ratio'] if state['aspect_ratio'] in ASPECT_RATIOS else '16:9',
                    fit='cover', resolution=state['resolution'] if state['resolution'] in RESOLUTIONS else '720p')
    sequence = Sequence(rate=rate, canvas=canvas, primary=tuple(primary), lanes=lanes)
    problems = media_problems(state['project'], sequence)
    if problems:
        raise RuntimeError('; '.join(problems))
    try:
        commit(state['project'], base.revision, sequence, 'commands', (), None, 'Logline to film')
    except Conflict:
        raise RuntimeError('The film was edited while the run was laying out the timeline. Press Resume.')
    log(s, state, 'Laid the clips on the timeline' + (' with music' if lanes else '') + '.')


def export(s, state):
    from .film_workflow import TERMINAL, create_export, get
    _step(s, state, 'export')
    item = create_export(state['project'])
    state['export_id'] = item['id']
    log(s, state, 'Exporting the film')
    while True:
        current = get(state['project'], item['id'])
        if current['status'] in TERMINAL:
            break
        time.sleep(POLL_SECONDS)
    if current['status'] != 'complete':
        raise RuntimeError(current.get('error') or 'The export failed')
    state['export_url'] = f"/api/projects/{state['project']}/film-media/{item['id']}"

