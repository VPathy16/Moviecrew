"""Make a character from a frame of the film.

The editor parks on a frame, the person draws a box around someone in it and
names them. This module grabs that frame from the clip's original video (not
the editing proxy), cuts the box out with a little room around it, and saves
the crop as a reference image. It then adds a character to the film's cast
whose sheet holds that crop, so the character shows up wherever the cast
does: the studio's cast sheets, New clip and "Keep faces on model".

Optionally it also draws the combined character sheet (face close-up plus
full body) from the crop, with the same code the studio's cast sheets use
(`world.generate_sheet_image`). That picture is paid unless the model is the
free offline preview, so the editor asks `/estimate` first and shows the
price. If the sheet picture fails, the character and its crop are kept.
"""
from __future__ import annotations

import os
import subprocess
import tempfile
import uuid
from pathlib import Path

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, model_validator

from .. import projects
from . import film_workflow as f
from . import world

router = APIRouter()

OPENROUTER_KEY_ENV = 'OPENROUTER_API_KEY'
OFFLINE = 'offline'
# Room kept around the drawn box, as a fraction of its own width and height on
# each side, so a tight box still keeps the whole head and shoulders.
MARGIN = 0.12
# The studio refuses uploads past this many references; stay inside it.
MAX_REFERENCES = 40


class Box(BaseModel):
    """The person, as fractions of the frame's width and height from the top left."""
    x: float = Field(ge=0, le=1, allow_inf_nan=False)
    y: float = Field(ge=0, le=1, allow_inf_nan=False)
    w: float = Field(ge=0.03, le=1, allow_inf_nan=False)
    h: float = Field(ge=0.03, le=1, allow_inf_nan=False)

    @model_validator(mode='after')
    def inside(self):
        if self.x + self.w > 1.001 or self.y + self.h > 1.001:
            raise ValueError('The box must lie inside the frame')
        return self


class FrameCharacterRequest(BaseModel):
    video_id: str = Field(min_length=1, max_length=200)
    time_s: float = Field(ge=0, allow_inf_nan=False)
    box: Box
    name: str = Field(min_length=1, max_length=200)
    description: str = Field(default='', max_length=6000)
    # The image model that draws the sheet; empty keeps only the crop.
    model: str = Field(default=OFFLINE, max_length=200)


class EstimateRequest(BaseModel):
    model: str = Field(min_length=1, max_length=200)


def padded(box: Box, margin: float = MARGIN) -> tuple[float, float, float, float]:
    """The box grown by `margin` of its size on every side, kept inside the frame."""
    x0 = max(0.0, box.x - box.w * margin)
    y0 = max(0.0, box.y - box.h * margin)
    x1 = min(1.0, box.x + box.w * (1 + margin))
    y1 = min(1.0, box.y + box.h * (1 + margin))
    return x0, y0, x1 - x0, y1 - y0


def crop_filter(box: Box, width: int, height: int) -> str:
    """An ffmpeg crop for the padded box, in whole even pixels."""
    x, y, w, h = padded(box)
    even = lambda v: max(2, int(round(v)) // 2 * 2)
    cw, ch = even(w * width), even(h * height)
    cx = min(max(0, int(round(x * width))), max(0, width - cw))
    cy = min(max(0, int(round(y * height))), max(0, height - ch))
    return f'crop={cw}:{ch}:{cx}:{cy}'


def grab_crop(source_path: str, time_s: float, box: Box, width: int, height: int, out: Path) -> None:
    """Save the padded box of the frame at `time_s` as a PNG."""
    f.run_ffmpeg(['-ss', f'{time_s:.6f}', '-i', source_path, '-frames:v', '1',
                  '-vf', crop_filter(box, width, height), str(out)])


def finished_video(project: str, video_id: str) -> dict:
    source = f.get(project, video_id)
    if source.get('kind') != 'video' or source.get('status') != 'complete' or not source.get('path') \
            or not Path(source['path']).is_file():
        raise HTTPException(400, 'Choose a finished video')
    return source


def frame_size(source: dict) -> tuple[int, int]:
    width, height = source.get('width'), source.get('height')
    if not width or not height:
        _, _, width, height = f.probe(source['path'])
    if not width or not height:
        raise HTTPException(400, 'Could not read the size of this video')
    return int(width), int(height)


@router.post('/api/projects/{project}/frame-character/estimate')
def estimate(project: str, req: EstimateRequest):
    """The price of drawing the sheet with `model` from one reference picture."""
    world.session(project)
    if req.model == OFFLINE:
        return {'estimated_cost_usd': 0.0, 'note': 'Free: an offline placeholder sheet, made on this computer.'}
    if not os.environ.get(OPENROUTER_KEY_ENV):
        raise HTTPException(400, 'Connect OpenRouter in the studio’s Settings to draw a sheet with this model')
    from .. import image_studio
    try:
        endpoint = image_studio.choose_endpoint(image_studio.endpoints(req.model), {}, True)
    except ValueError as exc:
        raise HTTPException(400, 'This model can’t draw from a reference picture. Choose another.') from exc
    except Exception as exc:
        raise HTTPException(502, 'Pricing is unavailable right now. Try again.') from exc
    amount = image_studio.estimate_cost(endpoint, 1, 1)
    return {'estimated_cost_usd': amount,
            'note': 'Estimated; the provider’s charge may differ.' if amount is not None
            else 'This model’s price can’t be estimated ahead; the real charge is recorded when it’s reported.'}


@router.post('/api/projects/{project}/frame-character')
def create(project: str, req: FrameCharacterRequest):
    s = world.session(project)
    source = finished_video(project, req.video_id)
    if req.time_s > (source.get('duration_s') or 0) + 0.05:
        raise HTTPException(400, 'That moment is past the end of the clip')
    name = req.name.strip()
    if not name:
        raise HTTPException(400, 'Give the character a name')
    model = req.model.strip()
    if model and model != OFFLINE and not os.environ.get(OPENROUTER_KEY_ENV):
        raise HTTPException(400, 'Connect OpenRouter in the studio’s Settings to draw a sheet with this model')
    with s.plan_lock:
        world.mutable(s)
        if len(s.image_references) >= MAX_REFERENCES:
            raise HTTPException(400, f'This film already has {MAX_REFERENCES} reference images. Remove some in the studio first.')
    width, height = frame_size(source)
    ref_id = uuid.uuid4().hex
    path = Path(s.session_dir) / 'references' / f'{ref_id}.png'
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as scratch:
        crop = Path(scratch) / 'crop.png'
        try:
            grab_crop(source['path'], min(req.time_s, max(0.0, (source.get('duration_s') or 0) - 0.04)),
                      req.box, width, height, crop)
        except (ValueError, OSError, subprocess.SubprocessError) as exc:
            raise HTTPException(502, 'Could not read that frame from the clip') from exc
        if not crop.is_file() or not crop.stat().st_size:
            raise HTTPException(502, 'Could not read that frame from the clip')
        path.write_bytes(crop.read_bytes())
    description = req.description.strip() or \
        f'{name}, exactly as seen in the reference picture taken from the film: same face, hair, build and clothing.'
    with s.plan_lock:
        world.mutable(s)
        s.image_references.append({'id': ref_id, 'name': f'{name} · From the film', 'path': str(path),
                                   'media_type': 'image/png', 'view': 'frame', 'model': 'frame',
                                   'source': {'video_id': source['id'], 'time_s': req.time_s, 'box': req.box.model_dump()}})
        entity = world.KINDS['characters'](id=uuid.uuid4().hex, name=name, description=description)
        s.project.bible.characters.append(entity)
        world.initialize_sheets(s)
        key = 'characters:' + entity.id
        sheet = s.world_sheets[key]
        sheet['reference_ids'] = [ref_id]
        sheet['from_frame'] = ref_id
        sheet['approved_version'] = sheet['version']
        projects.save(s)
    error = None
    if model:
        try:
            world.generate_sheet_image(project, key, world.SheetImage(version=sheet['version'], model=model, view='sheet'))
        except HTTPException as exc:
            error = f'The character was added with its picture from the film, but the sheet wasn’t drawn: {exc.detail}'
    with s.plan_lock:
        sheet = s.world_sheets[key]
        # The person chose this character on purpose: approve what they got,
        # so shots and New clip can use it without a trip to the studio.
        sheet['approved_version'] = sheet['version']
        projects.save(s)
        combined = sheet.get('character_views', {}).get('sheet')
        return {'key': key, 'name': sheet['name'], 'crop_id': ref_id, 'sheet_id': combined,
                'reference_ids': world.sheet_reference_ids(sheet), 'error': error}
