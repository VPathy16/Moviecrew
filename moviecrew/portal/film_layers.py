"""AI edit layers: an edit made to a span of one shot, kept as its own video.

The editor selects a range inside a shot, picks an edit (Relight or Edit with
prompt in this first version) and a model. This module trims that range from
the shot's take, sends it to an OpenRouter video-editing model, and stores
the result as a silent video item. The editor then places it in a video lane
over exactly that range, where it covers the shot below it; the original
footage is never changed. Export composites those lanes (see
`film_workflow.export_sequence`).

The job pipeline is the one Expand and Upscale use (`film_enhance`): the
item is saved before any paid call, the provider's job id is saved as soon
as it exists, and an interrupted job resumes by polling that id instead of
submitting again.

`offline` is a free model that makes a clearly labelled stand-in with
ffmpeg (a colour tint for Relight, black and white for a prompt edit), so the
whole flow can be tried without a provider key.
"""
from __future__ import annotations

import colorsys
import json
import os
import time
import uuid
from pathlib import Path
from typing import Literal, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, model_validator

from . import film_workflow as f

router = APIRouter()

OPENROUTER_KEY_ENV = 'OPENROUTER_API_KEY'
OFFLINE = 'offline'
BACKEND_PAID = 'openrouter-layer'
BACKEND_OFFLINE = 'offline-layer'
# A new area for a finished layer: its edited video blended in again, no model call.
BACKEND_AREA = 'area-layer'
BACKENDS = (BACKEND_PAID, BACKEND_OFFLINE, BACKEND_AREA)

# Shortest and longest range one edit may cover. Providers bill a minimum
# per job, and their length limits differ (Runway Aleph 2 is reported at
# about 30 s); 15 s keeps every model listed here inside its limit.
MIN_SECONDS = 0.5
MAX_SECONDS = 15.0

# Video-editing models offered for layers, in the order the editor lists
# them. Only models whose catalogue entry takes a video input belong here.
# `fallback` is the price used when the catalogue cannot be read (dollars
# per second of output, and the minimum per job), from the catalogue on
# 2026-12-19.
EDIT_MODELS = {
    'black-forest-labs/flux-video-edit': {
        'name': 'FLUX Video Edit', 'note': 'Fast and cheap; good for prompt edits and simple relights',
        'fallback': (0.03, 0.0),
    },
    'runway/aleph-2': {
        'name': 'Runway Aleph 2', 'note': 'Highest quality; keeps faces and motion best',
        'fallback': (0.28, 0.56), 'aspect_ratio': True,
    },
}
DEFAULT_MODEL = 'black-forest-labs/flux-video-edit'

OPERATIONS = {'relight': 'Relight', 'prompt_edit': 'Edit'}

KEEP = ('Keep everything else exactly as it is: the people, their faces, clothes and performance, '
        'the motion, the camera move, the framing, the timing and the set.')


class Light(BaseModel):
    """One light. `az` is degrees around the subject as seen from the camera:
    0 from the camera's side, negative toward frame left, positive toward
    frame right, ±180 from behind. `el` is degrees above (positive) or below
    (negative) eye level."""
    color: str = Field(pattern=r'^#[0-9A-Fa-f]{6}$')
    az: float = Field(ge=-180, le=180, allow_inf_nan=False)
    el: float = Field(ge=-90, le=90, allow_inf_nan=False)
    brightness: float = Field(default=80, ge=0, le=100, allow_inf_nan=False)
    softness: float = Field(default=40, ge=0, le=100, allow_inf_nan=False)


class Area(BaseModel):
    """A part of the frame, as fractions of its width and height from the top left.

    `feather` softens the edge, as a fraction of the frame's shorter side.
    """
    x: float = Field(ge=0, le=1, allow_inf_nan=False)
    y: float = Field(ge=0, le=1, allow_inf_nan=False)
    w: float = Field(ge=0.02, le=1, allow_inf_nan=False)
    h: float = Field(ge=0.02, le=1, allow_inf_nan=False)
    feather: float = Field(default=0.04, ge=0, le=0.25, allow_inf_nan=False)

    @model_validator(mode='after')
    def inside(self):
        if self.x + self.w > 1.001 or self.y + self.h > 1.001:
            raise ValueError('The area must lie inside the frame')
        return self


class LayerRequest(BaseModel):
    request_id: uuid.UUID
    video_id: str = Field(min_length=1, max_length=200)
    operation: Literal['relight', 'prompt_edit']
    start: float = Field(ge=0, allow_inf_nan=False)
    end: float = Field(gt=0, allow_inf_nan=False)
    model: str = Field(default=DEFAULT_MODEL, min_length=1, max_length=200)
    prompt: str = Field(default='', max_length=2000)
    preset: str = Field(default='', max_length=60)
    lights: list[Light] = Field(default_factory=list, max_length=3)
    area: Optional[Area] = None


# ---- prompts -------------------------------------------------------------------


def colour_name(hex_colour: str) -> str:
    """A plain name for a light's colour: what a gaffer would call it."""
    r, g, b = (int(hex_colour[i:i + 2], 16) / 255 for i in (1, 3, 5))
    hue, lightness, saturation = colorsys.rgb_to_hls(r, g, b)
    if saturation < 0.25 or lightness > 0.93:
        if r - b > 0.06:
            return 'warm white'
        if b - r > 0.04:
            return 'cool white'
        return 'neutral white'
    degrees = hue * 360
    for limit, name in ((15, 'red'), (45, 'warm amber'), (70, 'golden yellow'), (160, 'green'),
                        (200, 'cyan'), (250, 'blue'), (290, 'violet'), (335, 'magenta'), (361, 'red')):
        if degrees < limit:
            return name
    return 'red'


def direction(az: float, el: float) -> str:
    side = 'right' if az > 0 else 'left'
    a = abs(az)
    if a <= 20:
        where = 'from the front, near the camera'
    elif a <= 70:
        where = f'from the front {side}'
    elif a <= 110:
        where = f'from frame {side}, side on'
    elif a <= 160:
        where = f'from behind on the {side}'
    else:
        where = 'from directly behind the subject'
    if el < -20:
        height = 'low, shining up from below'
    elif el <= 15:
        height = 'at eye level'
    elif el <= 60:
        height = 'from above'
    else:
        height = 'from straight overhead'
    return f'{where}, {height}'


def light_sentence(light: Light, index: int) -> str:
    if abs(light.az) > 120:
        role = 'a rim light'
    else:
        role = ('the key light', 'a second light', 'an accent light')[min(index, 2)]
    strength = 'subtle' if light.brightness < 35 else 'moderate' if light.brightness < 75 else 'strong'
    quality = ('hard, with crisp shadows' if light.softness < 30 else
               'soft' if light.softness < 70 else 'very soft and wrapping, almost shadowless')
    return f'{role}: {strength} {colour_name(light.color)} light ({light.color.upper()}) {direction(light.az, light.el)}, {quality}'


def relight_prompt(lights: list[Light], notes: str = '') -> str:
    described = '; '.join(light_sentence(light, i) for i, light in enumerate(lights))
    parts = [f'Relight this shot. Change only the lighting. New lighting: {described}.',
             'Shadows, highlights and reflections follow the new lights consistently in every frame.',
             KEEP]
    if notes.strip():
        parts.insert(1, notes.strip().rstrip('.') + '.')
    return ' '.join(parts)


def edit_prompt(prompt: str) -> str:
    return f'{prompt.strip().rstrip(".")}. Change only what this asks for. {KEEP}'


def area_words(area: Area) -> str:
    """Where an area is, in words a model follows: a named part of the frame and its edges in percent."""
    cx, cy = area.x + area.w / 2, area.y + area.h / 2
    across = 'left' if cx < 0.36 else 'right' if cx > 0.64 else 'centre'
    down = 'top' if cy < 0.36 else 'bottom' if cy > 0.64 else 'middle'
    where = 'centre' if (across, down) == ('centre', 'middle') else f'{down} {across}' if across != 'centre' else f'{down} centre'
    pct = lambda v: round(v * 100)  # noqa: E731
    return (f'the {where} of the frame (from {pct(area.x)}% to {pct(area.x + area.w)}% across and '
            f'{pct(area.y)}% to {pct(area.y + area.h)}% down)')


def area_sentence(area: Optional[Area]) -> str:
    if not area:
        return ''
    return f'Make the change only in {area_words(area)}; leave everything outside that area exactly as it is.'


def model_prompt(req: LayerRequest) -> str:
    text = relight_prompt(req.lights, req.prompt) if req.operation == 'relight' else edit_prompt(req.prompt)
    sentence = area_sentence(req.area)
    return f'{text} {sentence}' if sentence else text


# ---- prices --------------------------------------------------------------------

_catalogue: dict[str, dict] = {}
_catalogue_read = 0.0


def _catalogue_entries() -> dict[str, dict]:
    """Catalogue entries for EDIT_MODELS, read at most every 10 minutes."""
    global _catalogue_read
    if time.monotonic() - _catalogue_read < 600 and _catalogue_read:
        return _catalogue
    _catalogue_read = time.monotonic()
    if not os.environ.get(OPENROUTER_KEY_ENV):
        return _catalogue
    try:
        from ..render_openrouter import OpenRouterRenderClient
        entries = OpenRouterRenderClient().models()
        _catalogue.clear()
        _catalogue.update({e['id']: e for e in entries if isinstance(e, dict) and e.get('id') in EDIT_MODELS})
    except Exception:
        pass  # keep what we had; prices fall back to EDIT_MODELS
    return _catalogue


def price(model: str, entry: Optional[dict] = None) -> tuple[float, float]:
    """(dollars per second of output, minimum dollars per job) for a model."""
    if model == OFFLINE:
        return 0.0, 0.0
    skus = (entry or {}).get('pricing_skus') or {}
    per_second, minimum = EDIT_MODELS[model]['fallback']
    try:
        if 'cents_per_second_output' in skus:
            per_second = float(skus['cents_per_second_output']) / 100
        if 'minimum_cents_per_generation' in skus:
            minimum = float(skus['minimum_cents_per_generation']) / 100
    except (TypeError, ValueError):
        pass
    return per_second, minimum


def estimate(model: str, seconds: float, entry: Optional[dict] = None) -> float:
    per_second, minimum = price(model, entry)
    return round(max(per_second * seconds, minimum), 2)


def storage_ready() -> bool:
    from .app import _asset_store
    store = _asset_store()
    return bool(store.serves_public_urls or store.name == 's3')


@router.get('/api/projects/{project}/layer-options')
def options(project: str):
    f.session(project)
    entries = _catalogue_entries()
    models = []
    for model_id, info in EDIT_MODELS.items():
        per_second, minimum = price(model_id, entries.get(model_id))
        models.append({'id': model_id, 'name': info['name'], 'note': info['note'],
                       'usd_per_second': per_second, 'usd_minimum': minimum, 'paid': True})
    models.append({'id': OFFLINE, 'name': 'Offline preview', 'paid': False, 'usd_per_second': 0, 'usd_minimum': 0,
                   'note': 'Free stand-in made on this computer: a tint for Relight, black and white for an edit'})
    return {'configured': bool(os.environ.get(OPENROUTER_KEY_ENV)), 'storage_ready': storage_ready(),
            'models': models, 'default_model': DEFAULT_MODEL,
            'min_seconds': MIN_SECONDS, 'max_seconds': MAX_SECONDS, 'operations': OPERATIONS}


@router.post('/api/projects/{project}/layers')
def create(project: str, req: LayerRequest):
    f.session(project)
    f.init()
    with f._lock:
        try:
            previous = f.get(project, str(req.request_id))
        except HTTPException:
            previous = None
        if previous:
            if previous.get('project') != project or previous.get('backend') not in BACKENDS:
                raise HTTPException(409, 'This request ID has already been used')
            return f.public(previous)
        source = f.get(project, req.video_id)
        if source.get('kind') != 'video' or source.get('status') != 'complete' or not source.get('path') \
                or not Path(source['path']).is_file():
            raise HTTPException(400, 'Choose a finished video')
        length = req.end - req.start
        if req.end <= req.start or req.end > (source.get('duration_s') or 0) + .05:
            raise HTTPException(400, 'The range must be inside the shot')
        if length < MIN_SECONDS - 1e-6:
            raise HTTPException(400, f'Make the range at least {MIN_SECONDS:g} seconds long')
        if length > MAX_SECONDS + 1e-6:
            raise HTTPException(400, f'Make the range {MAX_SECONDS:g} seconds or shorter; edit a longer stretch in parts')
        if req.operation == 'relight' and not req.lights:
            raise HTTPException(400, 'Add at least one light')
        if req.operation == 'prompt_edit' and not req.prompt.strip():
            raise HTTPException(400, 'Describe the change to make')
        offline = req.model == OFFLINE
        if not offline:
            if req.model not in EDIT_MODELS:
                raise HTTPException(400, 'Choose one of the listed editing models')
            if source.get('offline'):
                raise HTTPException(400, 'This shot is an offline preview; paid edits need a real video. Choose Offline preview to try the layer.')
            if not os.environ.get(OPENROUTER_KEY_ENV):
                raise HTTPException(400, 'Connect OpenRouter in Settings to make AI edits')
            if not storage_ready():
                raise HTTPException(400, 'Connect media storage in Settings first: the provider downloads the range from there')
        layer = {'operation': req.operation, 'label': OPERATIONS[req.operation], 'preset': req.preset.strip(),
                 'prompt': req.prompt.strip(), 'lights': [light.model_dump() for light in req.lights],
                 'start': req.start, 'end': req.end, 'model_prompt': model_prompt(req),
                 'area': req.area.model_dump() if req.area else None,
                 'source_duration_s': source.get('duration_s')}
        item = dict(id=str(req.request_id), project=project, kind='video', status='queued',
                    backend=BACKEND_OFFLINE if offline else BACKEND_PAID, layer=layer,
                    shot_id=source.get('shot_id', ''), source_id=source['id'], model=req.model,
                    model_name=EDIT_MODELS.get(req.model, {}).get('name', 'Offline preview'),
                    estimate_usd=0.0 if offline else estimate(req.model, length, _catalogue_entries().get(req.model)),
                    duration_s=length, created=time.time(), offline=offline)
        with f.db() as conn:
            try:
                conn.execute('INSERT INTO film_items VALUES (?,?,?,?)', (item['id'], project, 'video', json.dumps(item)))
            except Exception:
                raise HTTPException(409, 'This request ID has already been used') from None
    f.launch(project, item['id'])
    return f.public(item)


class AreaRequest(BaseModel):
    request_id: uuid.UUID
    area: Optional[Area] = None


@router.post('/api/projects/{project}/layers/{layer_id}/area')
def change_area(project: str, layer_id: str, req: AreaRequest):
    """A copy of a finished layer with the edit blended into another area (or the whole frame). Free."""
    f.session(project)
    f.init()
    with f._lock:
        try:
            previous = f.get(project, str(req.request_id))
        except HTTPException:
            previous = None
        if previous:
            if previous.get('backend') != BACKEND_AREA:
                raise HTTPException(409, 'This request ID has already been used')
            return f.public(previous)
        parent = f.get(project, layer_id)
        if parent.get('backend') not in BACKENDS or parent.get('status') != 'complete':
            raise HTTPException(400, 'Choose a finished AI layer')
        # Without an area a layer's own video is the edit; with one, the edit was kept beside it.
        edited = parent.get('raw_path') or parent.get('path')
        if not edited or not Path(edited).is_file():
            raise HTTPException(400, 'The edited video this layer came from is gone. Redo the edit instead.')
        layer = {**parent['layer'], 'area': req.area.model_dump() if req.area else None}
        item = dict(id=str(req.request_id), project=project, kind='video', status='queued', backend=BACKEND_AREA,
                    layer=layer, shot_id=parent.get('shot_id', ''), source_id=parent['source_id'], model=parent.get('model'),
                    model_name=parent.get('model_name'), estimate_usd=0.0,
                    raw_path=edited, area_of=parent['id'], duration_s=parent.get('duration_s'), created=time.time(),
                    offline=parent.get('offline', False))
        with f.db() as conn:
            try:
                conn.execute('INSERT INTO film_items VALUES (?,?,?,?)', (item['id'], project, 'video', json.dumps(item)))
            except Exception:
                raise HTTPException(409, 'This request ID has already been used') from None
    f.launch(project, item['id'])
    return f.public(item)


# ---- the job -------------------------------------------------------------------


def _trim(source_path: str, spec: dict, out: Path) -> None:
    """The range, picture only, as H.264: what the provider edits."""
    f.run_ffmpeg(['-ss', f"{spec['start']:.6f}", '-i', source_path, '-t', f"{spec['end'] - spec['start']:.6f}",
                  '-map', '0:v:0', '-an', '-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p',
                  '-movflags', '+faststart', str(out)])


def offline_filter(spec: dict) -> str:
    """A visibly different stand-in: tinted toward the key light, or black and white."""
    if spec['operation'] == 'relight' and spec.get('lights'):
        hex_colour = spec['lights'][0]['color']
        r, g, b = (int(hex_colour[i:i + 2], 16) / 255 for i in (1, 3, 5))
        mix = lambda c: f'{0.55 + 0.45 * c:.3f}'  # noqa: E731
        return f'colorchannelmixer=rr={mix(r)}:gg={mix(g)}:bb={mix(b)},eq=contrast=1.12'
    return 'hue=s=0,eq=contrast=1.15'


def _aspect_for(entry: dict, width: Optional[int], height: Optional[int]) -> Optional[str]:
    supported = entry.get('supported_aspect_ratios') or []
    if not supported or not width or not height:
        return None

    def value(ratio: str) -> float:
        a, b = ratio.split(':')
        return float(a) / float(b)
    want = width / height
    return min(supported, key=lambda ratio: abs(value(ratio) - want))


def _submit_and_wait(item: dict, trimmed: Path, raw: Path) -> bool:
    """Submit once, save the job id, and poll it; never submits a second time."""
    from ..render import JobStatus
    from ..render_openrouter import OpenRouterRenderClient
    from .app import _asset_store
    client = OpenRouterRenderClient(model=item['model'])
    if not item.get('provider_id'):
        if item['status'] in ('submitting', 'uncertain'):
            item.update(status='uncertain', error='The edit may have reached OpenRouter. Check its history before trying again.')
            f.put(item)
            return False
        asset = _asset_store().put_reference(str(trimmed), f"films/{item['project']}/layers/{item['id']}.mp4")
        body = {'model': item['model'], 'prompt': item['layer']['model_prompt'],
                'input_references': [{'type': 'video_url', 'video_url': {'url': asset.url}}]}
        if EDIT_MODELS.get(item['model'], {}).get('aspect_ratio'):
            source = f.get(item['project'], item['source_id'])
            ratio = _aspect_for(_catalogue_entries().get(item['model'], {}), source.get('width'), source.get('height'))
            if ratio:
                body['aspect_ratio'] = ratio
        item['status'] = 'submitting'
        f.put(item)
        result = client._call('POST', '/videos', body)
        if not result.get('id'):
            detail = str(result.get('error') or '')[:300]
            item.update(status='failed', error='OpenRouter did not accept the edit.' + (f' {detail}' if detail else ''))
            f.put(item)
            return False
        item.update(provider_id=result['id'], status='running')
        f.put(item)
    deadline = time.monotonic() + 1800
    while time.monotonic() < deadline:
        job = client.poll(item['provider_id'])
        if job.status == JobStatus.SUCCEEDED:
            from urllib.parse import quote
            job.video_url = client.api_root + '/videos/' + quote(item['provider_id'], safe='') + '/content'
            if not client.fetch(job, str(raw)):
                item.update(status='waiting', error='The edit finished but could not be downloaded. Resume to try again.')
                f.put(item)
                return False
            item['cost'] = job.cost
            return True
        if job.status == JobStatus.FAILED and job.raw is None:
            item.update(status='waiting', error='Could not reach OpenRouter. Resume checks the same job without paying again.')
            f.put(item)
            return False
        if job.is_terminal:
            item['status'] = 'failed'
            raise ValueError(job.error or 'The edit did not complete. The shot is unchanged.')
        time.sleep(4)
    item.update(status='waiting', error='Still processing. Resume to check the same job.')
    f.put(item)
    return False


def process(item: dict, output: Path) -> bool:
    """Make the layer video at `output`. False: stopped for now (status saved)."""
    spec = item['layer']
    source = f.get(item['project'], item['source_id'])
    trimmed = output.with_suffix('.source.mp4')
    if not trimmed.exists():
        _trim(source['path'], spec, trimmed)
    raw = output.with_suffix('.edited.mp4')
    if item['backend'] == BACKEND_AREA:
        edited = Path(item['raw_path'])
        if not edited.is_file():
            item['status'] = 'failed'
            raise ValueError('The edited video this layer came from is gone. Redo the edit instead.')
        bake(trimmed, edited, spec.get('area'), output)
        trimmed.unlink(missing_ok=True)
        return True
    if item['backend'] == BACKEND_OFFLINE:
        f.run_ffmpeg(['-i', str(trimmed), '-vf', offline_filter(spec), '-an', '-c:v', 'libx264', '-crf', '20',
                      '-pix_fmt', 'yuv420p', str(raw)])
    else:
        if not os.environ.get(OPENROUTER_KEY_ENV):
            item.update(status='waiting', error='Reconnect OpenRouter in Settings, then resume.')
            f.put(item)
            return False
        if not _submit_and_wait(item, trimmed, raw):
            return False
    duration = f.probe(raw)[0]
    if duration < 0.4:
        item['status'] = 'failed'
        raise ValueError('The provider returned a video too short to use. The shot is unchanged.')
    bake(trimmed, raw, spec.get('area'), output)
    trimmed.unlink(missing_ok=True)
    if spec.get('area'):
        # Kept so the area can be changed later without asking the model again.
        item['raw_path'] = str(raw)
    else:
        raw.unlink(missing_ok=True)
    return True


def area_filter(area: dict, width: int, height: int) -> str:
    """A white-inside, black-outside mask of the area, blurred by its feather (input label [m])."""
    x, y = round(area['x'] * width), round(area['y'] * height)
    w, h = max(2, round(area['w'] * width)), max(2, round(area['h'] * height))
    sigma = area.get('feather', 0) * min(width, height) / 2
    mask = (f'color=c=black:s={width}x{height}:r=24,format=gray,'
            f'drawbox=x={x}:y={y}:w={w}:h={h}:color=white:t=fill')
    if sigma >= 0.5:
        mask += f',gblur=sigma={sigma:.2f}'
    return mask


def bake(original: Path, edited: Path, area: Optional[dict], output: Path) -> None:
    """The layer video: the edit, silent; with an area, the edit only inside it over the original.

    A layer never carries sound: the shot's own sound keeps playing under it.
    """
    encode = ['-an', '-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', str(output)]
    if not area:
        f.run_ffmpeg(['-i', str(edited), '-map', '0:v:0', *encode])
        return
    _, _, width, height = f.probe(original)
    graph = (f'[1:v]scale={width}:{height},setsar=1,format=yuva420p[e];'
             f'{area_filter(area, width, height)}[m];'
             '[e][m]alphamerge[em];'
             '[0:v]setsar=1[o];[o][em]overlay=shortest=1:format=auto,format=yuv420p[v]')
    f.run_ffmpeg(['-i', str(original), '-i', str(edited), '-filter_complex', graph, '-map', '[v]', *encode])
