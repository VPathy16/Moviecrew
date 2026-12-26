"""Project-owned video jobs, selected cuts and local film export.

Legacy takes are never implicitly attached to a film. Every new video and export
has a durable UUID and owning project. Submission uncertainty is preserved rather
than automatically repeating a possibly billed request.
"""
from __future__ import annotations

import json
import asyncio
import logging
import math
import re
import shutil
import subprocess
import threading
import time
import unicodedata
import uuid
from array import array
from fractions import Fraction
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from .. import projects
from ..render import ShotSpec, JobStatus
from ..render_openrouter import ALWAYS_AUDIO_MODELS
from ..sequence import Sequence, duration, lane_clip_start, to_legacy_cut, transition_spans

router = APIRouter()
_active: set[str] = set()
_lock = threading.Lock()
TERMINAL = {'complete', 'failed', 'uncertain'}
# Models that take character reference images (OpenRouter's input_references)
# with no pinned frame. The catalogue has no field for this, so each entry is
# taken from the model's own OpenRouter page (read 2026-12-16); do not infer it
# from image-to-video support. Left out on purpose: Wan 3.0 Prime (page says
# text- and first-frame-to-video only), Veo 3.1, Runway Gen-4.5, Grok Imagine
# 1.5, H3 Max, FLUX.3 Video, and Hailuo 2.3 (its "reference images" reads as a
# starting image). Add a model here when its page says it takes references.
CHARACTER_VIDEO_MODELS = {
    'alibaba/happywan', 'alibaba/happywan-prime',  # "reference-to-video ... up to 50 images"
    'alibaba/wan-3.0',  # "reference-guided video generation"; OpenRouter's own input_references example
    'alibaba/happyhorse-1.0', 'alibaba/happyhorse-1.1',  # "a set of reference images"
    'black-forest-labs/flux-3-1-video',  # "up to 8 mixed image, video and audio references"
    'bytedance/seedance-2.0', 'bytedance/seedance-2.0-fast', 'bytedance/seedance-2.0-mini',
    'bytedance/seedance-2.5', 'bytedance/seedance-2.5-flash',  # "multimodal reference-to-video"
    'google/gemini-omni-1.1-flash', 'google/gemini-omni-1.2-flash',  # "subject and video references"
    'heygen/heygen-video-1',  # "a set of image, video, and audio references"
    'minimax/hailuo-3',  # "reference-driven generation"
    'meta/muse-video-2',  # "Up to 20 reference images keep characters and subjects consistent"
    'x-ai/grok-imagine-video',  # "reference-to-video ... up to seven reference images"
}
# Previz items (previz.py) are rendered locally, never through `work`.
PREVIZ_BACKEND = 'previz'
PREVIZ_INTERRUPTED = 'The app stopped before this previz finished. Request it again.'

# Provider error codes worth translating into plain, actionable language
# before they reach the user, instead of a raw vendor JSON fragment. Not a
# workaround — these are hard content-policy rejections with no parameter
# to disable them (Seedance refuses any reference image with a detectable
# real human face, to prevent non-consensual likeness generation) — only
# the wording changes, never the outcome.
_KNOWN_PROVIDER_ERRORS = {
    'InputImageSensitiveContentDetected.PrivacyInformation': (
        'This model refused the reference image because it detected a real '
        'human face. Seedance does not generate video from real-person '
        'likenesses under any settings - use an illustrated or stylized '
        'reference image, or choose a different video model for this shot.'
    ),
}


def _friendly_provider_error(detail: str) -> str:
    for code, message in _KNOWN_PROVIDER_ERRORS.items():
        if code in detail:
            return message
    return ''


def db():
    return projects.connect()


def init():
    with db() as conn:
        conn.execute('CREATE TABLE IF NOT EXISTS film_items (id TEXT PRIMARY KEY, project TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL)')
        conn.execute('CREATE TABLE IF NOT EXISTS film_cuts (project TEXT PRIMARY KEY, payload TEXT NOT NULL)')


def put(item):
    with db() as conn:
        conn.execute('INSERT INTO film_items VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload',
                     (item['id'], item['project'], item['kind'], json.dumps(item)))


def items(project):
    init()
    with db() as conn:
        return [json.loads(r[0]) for r in conn.execute('SELECT payload FROM film_items WHERE project=? ORDER BY rowid DESC', (project,))]


def get(project, item_id):
    init()
    with db() as conn:
        row = conn.execute('SELECT payload FROM film_items WHERE project=? AND id=?', (project, item_id)).fetchone()
    if not row:
        raise HTTPException(404, 'Video not found in this film')
    return json.loads(row[0])


def session(project):
    from .app import _session_or_error
    value, error = _session_or_error(project)
    if error:
        raise HTTPException(404, 'Film not found')
    return value


def folder(project):
    return Path(session(project).session_dir) / 'film_media'


def public(item):
    data = {k: v for k, v in item.items() if k not in {'path', 'captions_path', 'source_path', 'end_source_path', 'camera_reference_path', 'motion_source_path', 'provider_url', 'spec', 'reference_paths', 'fal_status_url', 'fal_response_url', 'raw_path'}}
    url = f"/api/projects/{item['project']}/film-media/{item['id']}" if item.get('path') and item['status'] == 'complete' else None
    # A sound item says so in its key, so code that plays every `video_url` never gets one.
    data['audio_url' if item['kind'] == 'audio' else 'video_url'] = url
    if url and item.get('captions_path'):
        data['captions_url'] = url + '/captions.srt'
    return data


def probe(path):
    """(duration, has_audio, width, height) measured from the file itself.

    Never trusted from what a request asked for: a provider (or the
    offline demo path) does not always honor a requested resolution
    exactly, and export needs to offer what the footage actually is, not
    what it was ordered as.
    """
    try:
        result = subprocess.run(['ffprobe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json', str(path)], capture_output=True, text=True, timeout=30, check=True)
        data = json.loads(result.stdout)
        video = next(s for s in data['streams'] if s['codec_type'] == 'video')
        duration = float(data['format'].get('duration') or video.get('duration') or 0)
        if not math.isfinite(duration) or duration <= 0:
            raise ValueError('Invalid duration')
        width, height = video.get('width'), video.get('height')
        return duration, any(s['codec_type'] == 'audio' for s in data['streams']), width, height
    except (OSError, ValueError, StopIteration, subprocess.SubprocessError) as exc:
        raise ValueError('This file is not a readable video. MP4 or MOV is recommended.') from exc


# Containers accepted for uploaded sound, keyed by ffprobe's format_name, with
# the extension the file is stored under and the media type it is served as.
# Decided by what ffprobe finds in the bytes, never by the uploaded name.
SOUND_FORMATS = {
    'wav': ('wav', 'audio/wav'),
    'mp3': ('mp3', 'audio/mpeg'),
    'mov,mp4,m4a,3gp,3g2,mj2': ('m4a', 'audio/mp4'),
    'aac': ('aac', 'audio/aac'),
    'flac': ('flac', 'audio/flac'),
    'ogg': ('ogg', 'audio/ogg'),
}
SOUND_HINT = 'WAV, MP3, M4A/AAC, FLAC or OGG'


def _ffprobe(path):
    """ffprobe's streams and format for a file; ValueError if it cannot read it."""
    try:
        result = subprocess.run(['ffprobe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json', str(path)],
                                capture_output=True, text=True, timeout=30, check=True)
        data = json.loads(result.stdout)
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        raise ValueError(f'This file is not a readable sound file. Choose {SOUND_HINT}.') from exc
    if not isinstance(data, dict):
        raise ValueError(f'This file is not a readable sound file. Choose {SOUND_HINT}.')
    return data


def _first_audio_stream(data):
    for stream in data.get('streams') or []:
        try:
            channels = int(stream.get('channels') or 0)
        except (TypeError, ValueError):
            channels = 0
        if stream.get('codec_type') == 'audio' and channels > 0:
            return stream, channels
    return None, 0


def _positive_seconds(*values):
    for value in values:
        try:
            seconds = float(value)
        except (TypeError, ValueError):
            continue
        if math.isfinite(seconds) and seconds > 0:
            return seconds
    return None


def probe_sound(path):
    """What an uploaded sound file is, measured from the file itself.

    Returns duration_s, sample_rate, channels, codec, and the extension and
    media type of its container. Raises ValueError with a message for the
    person uploading: unreadable, no audio stream, a container browsers do
    not play, or no positive duration.
    """
    data = _ffprobe(path)
    stream, channels = _first_audio_stream(data)
    if stream is None:
        raise ValueError(f'This file has no sound in it. Choose a sound file such as {SOUND_HINT}.')
    container = SOUND_FORMATS.get((data.get('format') or {}).get('format_name'))
    if container is None:
        raise ValueError(f'This kind of sound file is not supported. Choose {SOUND_HINT}.')
    seconds = _positive_seconds((data.get('format') or {}).get('duration'), stream.get('duration'))
    try:
        sample_rate = int(stream.get('sample_rate') or 0)
    except (TypeError, ValueError):
        sample_rate = 0
    if seconds is None or sample_rate <= 0:
        raise ValueError('This sound file has no measurable length.')
    return {'duration_s': seconds, 'sample_rate': sample_rate, 'channels': channels,
            'codec': stream.get('codec_name'), 'extension': container[0], 'media_type': container[1]}


def sound_channels(path):
    """Channel count of a file's first audio stream, or None if it has no sound."""
    return _first_audio_stream(_ffprobe(path))[1] or None


MAX_NAME = 120


def display_name(raw, fallback):
    """A name fit to show: control and formatting characters (bidi overrides
    included) become spaces, whitespace runs collapse, at most MAX_NAME
    characters. Only ever displayed, never part of a path."""
    text = ''.join(' ' if unicodedata.category(ch)[0] == 'C' else ch for ch in raw or '')
    return ' '.join(text.split())[:MAX_NAME].strip() or fallback


def run_ffmpeg(args):
    result = subprocess.run(['ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error', '-xerror', '-y', *args], capture_output=True, text=True, timeout=1800)
    if result.returncode:
        logging.getLogger(__name__).error('ffmpeg failed: %s', result.stderr[-2000:])
        raise ValueError('Video processing failed. Check the source clips and available disk space.')


def run_ffmpeg_capture(args):
    """Like run_ffmpeg, but returns stdout instead of discarding it.

    A non-zero exit is treated as "no audio" (empty bytes), not raised: a
    silent or video-only clip is an ordinary case for a waveform request,
    not a processing failure.
    """
    result = subprocess.run(['ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error', *args], capture_output=True, timeout=60)
    if result.returncode:
        logging.getLogger(__name__).error('ffmpeg waveform extraction failed: %s', result.stderr[-2000:].decode(errors='replace'))
        return b''
    return result.stdout


def extract_waveform(path, buckets=400):
    """Normalized (0-1) per-bucket peak amplitudes for a waveform lane; [] if silent/unreadable."""
    raw = run_ffmpeg_capture(['-i', str(path), '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', '-acodec', 'pcm_s16le', 'pipe:1'])
    if not raw:
        return []
    samples = array('h', raw[: len(raw) - len(raw) % 2])
    if not samples:
        return []
    bucket_size = max(1, len(samples) // buckets)
    peaks = [max(abs(s) for s in samples[i:i + bucket_size]) for i in range(0, len(samples), bucket_size)]
    top = max(peaks) or 1
    return [round(p / top, 4) for p in peaks]


_waveform_cache = {}


class RegenerateTarget(BaseModel):
    """Marks a video request as a fresh take for an existing cut clip.

    Purely a durable tag carried on the item (like `enhancement`/`extension`
    elsewhere in this file) — it never triggers any server-side replace.
    Editing owns the cut; the frontend decides whether/when to swap this
    result in once it's ready for review.
    """
    video_id: str
    start: float = Field(ge=0, allow_inf_nan=False)
    end: float = Field(gt=0, allow_inf_nan=False)
    # The specific cut clip instance this take is a candidate for, not just
    # its content: two clips can share video_id/start/end (the same trim
    # added twice, or an exact split), and matching only on those would let
    # "Replace this clip" replace the wrong one. Optional so an older
    # in-flight job created before this field existed still round-trips.
    clip_id: str | None = None


class ConnectTarget(BaseModel):
    """Marks a video request as a bridge between two adjacent cut clips.

    Same non-destructive contract as RegenerateTarget: purely a durable tag,
    never a server-side insert. The frontend splices the finished clip in
    between the two once it's ready for review, after confirming both are
    still adjacent and unchanged.
    """
    before_clip_id: str
    before_video_id: str
    before_start: float = Field(ge=0, allow_inf_nan=False)
    before_end: float = Field(gt=0, allow_inf_nan=False)
    after_clip_id: str
    after_video_id: str
    after_start: float = Field(ge=0, allow_inf_nan=False)
    after_end: float = Field(gt=0, allow_inf_nan=False)


class MotionSource(BaseModel):
    """A stretch of a finished film video whose motion a new character clip copies."""
    video_id: str = Field(min_length=1, max_length=200)
    start: float = Field(ge=0, allow_inf_nan=False)
    end: float = Field(gt=0, allow_inf_nan=False)


# A motion reference longer than this is cut down: providers bill input video by the
# second and the tested models (HappyWan, Wan 3.0) take short references.
MOTION_MAX_SECONDS = 15

# Appended to the prompt of a character clip that copies a video's motion. Worded
# after the 2026-12-21 stunt test, where both HappyWan and Wan 3.0 followed it
# frame for frame; a looser "move like the man in the video" let HappyWan turn
# the subject around.
MOTION_PROMPT = (' Copy the reference video exactly: the same actions with the same timing, '
                 'the same direction of movement and the same positions in the frame, and the same '
                 'camera angle, framing and camera movement. Replace the person in the reference video '
                 'with the character from the reference image, keeping their face, hair, build and clothes.')


from .placement import Placement, place as place_on_timeline


class VideoRequest(BaseModel):
    request_id: uuid.UUID
    shot_id: str
    frame_id: str = ''
    anchor_position: Literal['first_frame', 'last_frame'] = 'first_frame'
    # Set alongside frame_id to request a clip conditioned on BOTH a first
    # and a last frame — the "Connect" feature bridging two clips. Only
    # valid with reference_mode 'shot'; anchor_position is ignored.
    end_frame_id: str = ''
    reference_mode: Literal['shot', 'character', 'text'] = 'shot'
    reference_ids: list[str] = Field(default_factory=list, max_length=9)
    prompt: str = Field(min_length=1, max_length=20000)
    model: str
    duration_s: int = Field(default=5, ge=1, le=60)
    aspect_ratio: str = '16:9'
    resolution: str = '720p'
    audio: bool = False
    regenerate_of: RegenerateTarget | None = None
    connect_of: ConnectTarget | None = None
    # A finished previz of this film (see previz.py) whose camera the video
    # should follow. Only with reference_mode 'shot' and no end_frame_id: the
    # storyboard image then travels as a reference next to the previz rather
    # than as a pinned first frame, because a provider that is handed a
    # frame ignores reference inputs.
    camera_reference_id: str = Field(default='', max_length=64)
    # Copy motion: a stretch of a film video whose movement and camera a
    # character clip follows. Only with reference_mode 'character'.
    motion_of: MotionSource | None = None
    # Put the finished video on the timeline from the server (placement.py),
    # for a client that may be closed when it finishes. Absent: nothing is placed.
    place: Placement | None = None


# Appended to the prompt of a video that follows a previz, so the model takes
# the camera from it and nothing else.
CAMERA_REFERENCE_PROMPT = (' Follow the camera position, framing and camera movement of the reference video exactly. '
                           'The reference video is a grey-box camera rehearsal: do not copy its stand-in figure, '
                           'checkered floor or plain sky; take the look, characters and setting from the reference image and this description.')


def camera_reference(project, req, caps):
    """The previz item a request asks the camera to follow, or None; 400 when it cannot be used."""
    if not req.camera_reference_id:
        return None
    if req.reference_mode != 'shot' or req.end_frame_id:
        raise HTTPException(400, 'A camera preview can only guide a video made from one storyboard image')
    if req.anchor_position != 'first_frame':
        raise HTTPException(400, 'A camera preview cannot guide an extension that must end on a frame')
    try:
        item = get(project, req.camera_reference_id)
    except HTTPException:
        item = None
    if not item or not item.get('previz') or item.get('status') != 'complete' or not item.get('path') or not Path(item['path']).is_file():
        raise HTTPException(400, 'Choose a finished camera preview from this film')
    if not caps.supports_video_reference:
        raise HTTPException(400, 'This model cannot follow a camera preview. Choose one that accepts a reference video.')
    return item


def picture_as_reference(client, model):
    """True when a model cannot pin a starting frame but does take reference images.

    Muse Video 2 lists no frame positions, yet accepts images in
    input_references. A shot's image version then goes there: it guides the
    look and subject but is not the exact first frame.
    """
    if 'first_frame' in frame_positions(client, model):
        return False
    entry = next((m for m in client.models() if m['id'] == model), {})
    kinds = [m.get('type') if isinstance(m, dict) else m for m in entry.get('input_modalities') or []]
    return model in CHARACTER_VIDEO_MODELS or 'image' in kinds


def frame_positions(client, model):
    entry = next((m for m in client.models() if m['id'] == model), {})
    positions = entry.get('supported_frame_images')
    if isinstance(positions, list):
        return [p for p in positions if p in ('first_frame', 'last_frame')]
    # Legacy providers advertise only a combined flag. Never infer ending-frame support.
    return ['first_frame'] if client.capabilities(model).supports_first_last_frame else []


def motion_source(project, req, caps):
    """The finished video a Copy motion request follows, or None; 400 when it cannot be used."""
    if not req.motion_of:
        return None
    if req.reference_mode != 'character':
        raise HTTPException(400, 'Copy motion needs character references')
    if req.camera_reference_id:
        raise HTTPException(400, 'Follow either a previz camera or a video’s motion, not both')
    if not caps.supports_video_reference:
        raise HTTPException(400, 'This model cannot take a reference video. Choose HappyWan or Wan 3.0')
    try:
        source = get(project, req.motion_of.video_id)
    except HTTPException:
        raise HTTPException(400, 'Choose a finished video in this film to copy the motion from') from None
    if source.get('kind') != 'video' or source.get('status') != 'complete' or not source.get('path') \
            or not Path(source['path']).is_file():
        raise HTTPException(400, 'Choose a finished video in this film to copy the motion from')
    start, end = req.motion_of.start, req.motion_of.end
    if end <= start or end > (source.get('duration_s') or 0) + .05:
        raise HTTPException(400, 'The motion range must be inside the video')
    if end - start < 1 - 1e-6:
        raise HTTPException(400, 'Copy at least 1 second of motion')
    if end - start > MOTION_MAX_SECONDS + 1e-6:
        raise HTTPException(400, f'Copy at most {MOTION_MAX_SECONDS} seconds of motion at a time')
    return source


def prepare(project, req):
    from .app import _render_client
    s = session(project)
    if s.plan_progress.status != 'complete':
        raise HTTPException(409, 'Wait for the crew to finish planning')
    if not any(shot.id == req.shot_id for scene in s.project.scenes for shot in scene.shots):
        raise HTTPException(404, 'Shot not found in this film')
    frame = next((f for f in s.versions if f.shot_id == req.shot_id and f.version_id == req.frame_id and f.status == 'ok' and f.image_path), None)
    if req.reference_mode == 'shot' and (frame is None or not Path(frame.image_path).is_file()):
        raise HTTPException(400, 'Choose an existing image version for this shot')
    end_frame = None
    if req.end_frame_id:
        if req.reference_mode != 'shot':
            raise HTTPException(400, 'Connecting two frames requires shot mode')
        # Unlike frame_id, not constrained to req.shot_id: the two clips a
        # connect job bridges usually belong to different shots. version_id
        # is a uuid4, globally unique, so this stays unambiguous.
        end_frame = next((f for f in s.versions if f.version_id == req.end_frame_id and f.status == 'ok' and f.image_path), None)
        if end_frame is None or not Path(end_frame.image_path).is_file():
            raise HTTPException(400, 'Choose an existing image version for the ending frame')
    client, error = _render_client()
    if error:
        raise HTTPException(503, 'Your video connection needs attention in Settings')
    if req.model not in {m['id'] for m in client.models()}:
        raise HTTPException(400, 'Choose an available video model')
    caps = client.capabilities(req.model)
    if req.reference_mode == 'shot' and end_frame:
        positions = frame_positions(client, req.model)
        if 'first_frame' not in positions or 'last_frame' not in positions:
            raise HTTPException(400, 'This model does not support connecting two frames')
        for candidate, role in ((frame, 'first_frame'), (end_frame, 'last_frame')):
            extension = candidate.settings.get('extension') if candidate else None
            if not extension:
                continue
            expected = 'last_frame' if extension['direction'] == 'before' else 'first_frame'
            if role != expected:
                raise HTTPException(400, 'The extension boundary must be used as the '+expected.replace('_', ' '))
    elif req.reference_mode == 'shot':
        if req.anchor_position == 'last_frame':
            # The catalogue lists last_frame as a position, but providers
            # (Veo, Seedance, Kling…) refuse an ending frame on its own:
            # "last_frame requires a first_frame". Ask for a start instead
            # of sending a request that is certain to be rejected.
            raise HTTPException(400, 'Ending on a picture needs a starting picture too. Choose one under “Starts on”.')
        if req.anchor_position not in frame_positions(client, req.model) and not (
                req.anchor_position == 'first_frame' and picture_as_reference(client, req.model)):
            raise HTTPException(400, 'This model does not support the required '+req.anchor_position.replace('_', ' '))
        if frame and frame.settings.get('extension'):
            expected = 'last_frame' if frame.settings['extension']['direction'] == 'before' else 'first_frame'
            if req.anchor_position != expected:
                raise HTTPException(400, 'The extension boundary must be used as the '+expected.replace('_', ' '))
    if req.reference_mode == 'character':
        if client.name == 'fake':
            raise HTTPException(400, 'Character-only video requires a connected video provider')
        if req.model not in CHARACTER_VIDEO_MODELS:
            raise HTTPException(400, 'This model does not take character references. Choose one that does, such as Seedance, HappyWan, Wan 3.0 or Grok Imagine Video')
        if req.frame_id and not (frame and frame.settings.get('extension')):
            raise HTTPException(400, 'Character-only mode cannot include a shot frame')
        refs = {r['id']: r for r in s.image_references}
        if not req.reference_ids or len(req.reference_ids) != len(set(req.reference_ids)):
            raise HTTPException(400, 'Choose one or more distinct character references')
        if any(r not in refs or not Path(refs[r]['path']).is_file() for r in req.reference_ids):
            raise HTTPException(400, 'Choose references belonging to this film')
        if caps.max_image_references is not None and len(req.reference_ids) > caps.max_image_references:
            raise HTTPException(400, 'Too many references for this model')
    elif req.reference_mode == 'text':
        if req.frame_id or req.reference_ids:
            raise HTTPException(400, 'Text-only video cannot include images')
        if client.name == 'fake':
            raise HTTPException(400, 'Choose a connected video model for text-only generation')
    elif (caps.max_image_references == 0 or not caps.supports_first_last_frame) and not (
            not end_frame and picture_as_reference(client, req.model)):
        raise HTTPException(400, 'Choose a model that supports a storyboard image as its first frame')
    if req.duration_s > caps.max_duration_s:
        raise HTTPException(400, f'This model supports up to {caps.max_duration_s} seconds')
    if caps.supported_durations and req.duration_s not in caps.supported_durations:
        raise HTTPException(400, 'Choose a supported duration: ' + ', '.join(map(str, caps.supported_durations)) + ' seconds')
    if req.aspect_ratio not in (caps.supported_aspect_ratios or ('16:9',)):
        raise HTTPException(400, 'Choose a supported video aspect ratio')
    if req.resolution not in (caps.supported_resolutions or ('720p',)):
        raise HTTPException(400, 'Choose a supported video resolution')
    if req.audio and not caps.supports_audio:
        raise HTTPException(400, 'This model does not support generated audio')
    if req.reference_mode == 'shot' and client.name != 'fake' and (
        frame.model in ('offline', 'MockImageProvider')
        or (end_frame and end_frame.model in ('offline', 'MockImageProvider'))
    ):
        raise HTTPException(400, 'Create a real storyboard image before using paid video generation')
    spec = ShotSpec(shot_id=req.shot_id, prompt=req.prompt, duration_s=req.duration_s,
                    aspect_ratio=req.aspect_ratio, resolution=req.resolution, generate_audio=req.audio)
    motion = motion_source(project, req, caps)
    if motion:
        # Only a marker here, so estimates price the video input; the trimmed range is uploaded at submission.
        spec.reference_video = motion['path']
        spec.prompt = req.prompt + MOTION_PROMPT
    previz = camera_reference(project, req, caps)
    if previz:
        # Only a marker here, so estimates price the video input; the real URL is made at submission.
        spec.reference_video = previz['path']
        spec.prompt = req.prompt + CAMERA_REFERENCE_PROMPT
    return client, frame, spec, end_frame


@router.get('/api/projects/{project}/video-models')
def models(project: str):
    session(project)
    from .app import _render_client
    client, error = _render_client()
    if error:
        raise HTTPException(503, 'Video connection unavailable')
    result = []
    for model in client.models():
        c = client.capabilities(model['id'])
        starts_from_image = c.max_image_references != 0 and c.supports_first_last_frame
        # A model with no starting-frame support (Muse Video 2) can still make
        # a shot from text or from character references. Leave out only the
        # ones that cannot start from text at all: avatar, edit and upscale
        # models that require an audio or video input.
        needs = model.get('required_input_modalities')
        from_text = model['id'] in CHARACTER_VIDEO_MODELS or (isinstance(needs, list) and set(needs) <= {'text'})
        if not starts_from_image and not from_text:
            continue
        result.append({'id': model['id'], 'name': 'Offline preview · no AI generation' if client.name == 'fake' else model.get('name', model['id']),
                       'duration_max': c.max_duration_s, 'durations': c.supported_durations, 'ratios': c.supported_aspect_ratios or ['16:9'],
                       'resolutions': c.supported_resolutions or ['720p'], 'audio': c.supports_audio,
                       'frame_positions': frame_positions(client, model['id']),
                       'camera_reference': bool(c.supports_video_reference),
                       'picture_as_reference': picture_as_reference(client, model['id']),
                       'audio_always': model['id'] in ALWAYS_AUDIO_MODELS,
                       # Can make a shot from words alone (the phone app's opening shot).
                       'from_text': bool(from_text) and client.name != 'fake',
                       'character_references': model['id'] in CHARACTER_VIDEO_MODELS})
    return {'models': result, 'offline': client.name == 'fake'}


@router.post('/api/projects/{project}/video-estimate')
def estimate(project: str, req: VideoRequest):
    client, frame, spec, end_frame = prepare(project, req)
    # Estimating never uploads media or submits a generation.
    if end_frame:
        spec.first_frame, spec.last_frame = str(frame.image_path), str(end_frame.image_path)
    else:
        spec.reference_images = ([r['path'] for r in session(project).image_references if r['id'] in req.reference_ids]
                                 if req.reference_mode == 'character' else [] if req.reference_mode == 'text' else [str(frame.image_path)])
    return {'cost': client.estimate_cost(spec, model=req.model), 'offline': client.name == 'fake'}


@router.post('/api/projects/{project}/videos')
def create_video(project: str, req: VideoRequest):
    init()
    request_id = str(req.request_id)
    with _lock:
        try:
            existing = get(project, request_id)
        except HTTPException:
            existing = None
        if existing:
            return public(existing)
        client, frame, spec, end_frame = prepare(project, req)
        from dataclasses import asdict
        item = {'id': request_id, 'project': project, 'kind': 'video', 'status': 'queued',
                'shot_id': req.shot_id, 'frame_id': req.frame_id, 'prompt': req.prompt,
                'anchor_position': req.anchor_position,
                'end_frame_id': req.end_frame_id,
                # A connect job's boundary frames come through the same
                # extension-boundary endpoint and carry the same metadata,
                # but this is not an extend job — tagging it 'extension'
                # too would surface a second, misleading insert action.
                # Extend before sends a chosen start and the boundary as its
                # end, so there the extension rides on the end frame.
                'extension': (end_frame.settings.get('extension') if end_frame and not req.connect_of
                              else frame.settings.get('extension') if frame and not req.end_frame_id else None),
                'regenerate_of': req.regenerate_of.model_dump() if req.regenerate_of else None,
                'connect_of': req.connect_of.model_dump() if req.connect_of else None,
                'model': req.model, 'backend': client.name, 'source_path': frame.image_path if req.reference_mode == 'shot' else '',
                'end_source_path': end_frame.image_path if end_frame else '',
                'camera_reference_id': req.camera_reference_id if spec.reference_video and not req.motion_of else '',
                'camera_reference_path': spec.reference_video if req.camera_reference_id else '',
                'motion_of': req.motion_of.model_dump() if req.motion_of else None,
                'motion_source_path': spec.reference_video if req.motion_of else '',
                'reference_mode': req.reference_mode, 'reference_ids': req.reference_ids if req.reference_mode == 'character' else [],
                'reference_paths': [next(r['path'] for r in session(project).image_references if r['id'] == rid) for rid in req.reference_ids] if req.reference_mode == 'character' else [],
                'place': req.place.model_dump() if req.place else None,
                'spec': asdict(spec), 'duration_s': req.duration_s, 'created': time.time(), 'offline': client.name == 'fake'}
        # Reserve the request atomically; an ID owned by another film cannot overwrite it.
        with db() as conn:
            try:
                conn.execute('INSERT INTO film_items VALUES (?,?,?,?)', (request_id, project, 'video', json.dumps(item)))
            except Exception as exc:
                raise HTTPException(409, 'This request ID has already been used') from exc
    launch(project, request_id)
    return public(item)


def launch(project, item_id):
    with _lock:
        if item_id in _active:
            return
        _active.add(item_id)
    threading.Thread(target=work, args=(project, item_id), daemon=True).start()


def work(project, item_id):
    item = get(project, item_id)
    try:
        dest = folder(project)
        dest.mkdir(parents=True, exist_ok=True)
        output = dest / (item_id + '.mp4')
        if item['status'] in TERMINAL:
            return
        if item.get('backend') in ('fal-enhance', 'openrouter-enhance'):
            from .film_enhance import process
            if not process(item, output):
                return
        elif item.get('backend') in ('openrouter-layer', 'offline-layer', 'area-layer'):
            from .film_layers import process as make_layer
            if not make_layer(item, output):
                return
        elif item['kind'] == 'export':
            export_movie(item, output)
        elif item.get('backend') == 'upload':
            run_ffmpeg(['-i', item['source_path'], '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'libx264', '-preset', 'fast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', str(output)])
        elif item.get('offline'):
            # A clearly labelled playable demo, never passed off as an AI video.
            spec = item['spec']
            w, h = (640, 360) if spec['aspect_ratio'] == '16:9' else (360, 640)
            try:
                from ..image import MockImageProvider
                if Path(item['source_path']).read_bytes() == MockImageProvider._BYTES:
                    raise ValueError('Legacy mock image')
                run_ffmpeg(['-loop', '1', '-i', item['source_path'], '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
                        '-t', str(spec['duration_s']), '-vf', f'scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1',
                        '-r', '24', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', str(output)])
            except ValueError:
                # Older mock frames were signature-only PNG fixtures. A demo
                # placeholder stays explicitly offline and cannot enter paid work.
                item['demo_placeholder'] = True
                run_ffmpeg(['-f', 'lavfi', '-i', f'color=c=0x263329:s={w}x{h}:r=24',
                            '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', str(spec['duration_s']),
                            '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', str(output)])

        else:
            from .app import _render_client, _asset_store
            client, error = _render_client()
            if error or client.name != item['backend']:
                item.update(status='waiting', error='Reconnect the original video provider in Settings, then resume.')
                put(item)
                return
            if not item.get('provider_id'):
                if item['status'] in ('submitting', 'uncertain'):
                    item.update(status='uncertain', error='Submission may have reached the provider. Check its job history before generating again.')
                    put(item)
                    return
                store = _asset_store()
                if item.get('reference_mode') != 'text' and not store.serves_public_urls and store.name != 's3':
                    raise ValueError('Connect media storage in Settings before generating a video')
                from ..image_studio import media_type
                spec = ShotSpec(**item['spec'])
                if item.get('reference_mode') == 'text':
                    spec.first_frame = None
                    spec.last_frame = None
                    spec.reference_images = []
                elif item.get('reference_mode') == 'character':
                    spec.first_frame = None
                    spec.last_frame = None
                    spec.reference_images = []
                    for rid, path in zip(item['reference_ids'], item['reference_paths']):
                        mime = media_type(Path(path).read_bytes())
                        suffix = {'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp'}[mime]
                        asset = store.put_reference(path, f"films/{project}/characters/{rid}.{suffix}")
                        spec.reference_images.append(asset.url)
                    spec.reference_video = None
                    if item.get('motion_of'):
                        # Copy motion: the chosen range, picture only, goes next to the characters.
                        motion = item['motion_of']
                        trimmed = dest / f"{item_id}-motion.mp4"
                        run_ffmpeg(['-ss', f"{motion['start']:.6f}", '-i', item['motion_source_path'],
                                    '-t', f"{motion['end'] - motion['start']:.6f}", '-map', '0:v:0', '-an',
                                    '-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', str(trimmed)])
                        spec.reference_video = store.put_reference(str(trimmed), f"films/{project}/motion/{item_id}.mp4").url
                else:
                    mime = media_type(Path(item['source_path']).read_bytes())
                    suffix = {'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp'}[mime]
                    asset = store.put_reference(item['source_path'], f"films/{project}/frames/{item['frame_id']}.{suffix}")
                    spec.reference_images = [asset.url]
                    spec.first_frame = asset.url if item.get('anchor_position', 'first_frame') == 'first_frame' else None
                    spec.last_frame = asset.url if item.get('anchor_position') == 'last_frame' else None
                    spec.reference_video = None
                    if picture_as_reference(client, item['model']):
                        # No frame to pin on this model: the picture travels as a reference.
                        spec.first_frame = spec.last_frame = None
                    if item.get('camera_reference_path'):
                        # Following a previz: the storyboard image and the previz both go
                        # as references, with no pinned frame for the provider to prefer.
                        previz = store.put_reference(item['camera_reference_path'], f"films/{project}/previz/{item['camera_reference_id']}.mp4")
                        spec.reference_video = previz.url
                        spec.first_frame = None
                    if item.get('end_source_path'):
                        end_mime = media_type(Path(item['end_source_path']).read_bytes())
                        end_suffix = {'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp'}[end_mime]
                        end_asset = store.put_reference(item['end_source_path'], f"films/{project}/frames/{item['end_frame_id']}.{end_suffix}")
                        spec.reference_images = []
                        spec.first_frame = asset.url
                        spec.last_frame = end_asset.url
                # Persist non-secret input evidence, without expiring signed URLs.
                item['input_evidence'] = {'mode': item.get('reference_mode', 'shot'),
                                          'frame_images': len([f for f in (spec.first_frame, spec.last_frame) if f]),
                                          'input_references': 0 if (spec.first_frame or spec.last_frame) else len(spec.reference_images),
                                          'reference_videos': 1 if spec.reference_video else 0}
                item['status'] = 'submitting'
                put(item)
                job = client.submit(spec, model=item['model'])
                if not job.job_id:
                    detail = re.sub(r'https?://\S+', '[provider URL]', str(job.error or ''))
                    detail = re.sub(r'sk-or-v1-[A-Za-z0-9]+', '[redacted]', detail)[:500]
                    rejected = (job.raw or {}).get('http_status') in (400, 401, 402, 403, 404, 422, 429)
                    friendly = _friendly_provider_error(detail) if rejected else ''
                    message = friendly or (('The provider rejected this request.' if rejected else 'The provider did not return a job ID. Check its history before retrying.') + (' Details: '+detail if detail else ''))
                    item.update(status='failed' if rejected else 'uncertain', error=message)
                    put(item)
                    return
                item.update(provider_id=job.job_id, status='running')
                put(item)
            deadline = time.monotonic() + 1800
            while time.monotonic() < deadline:
                job = client.poll(item['provider_id'])
                if job.status == JobStatus.SUCCEEDED:
                    item['cost'] = job.cost
                    saved = client.fetch(job, str(output))
                    if not saved:
                        item.update(status='waiting', error='Video completed but could not be downloaded. Resume to recover it.')
                        put(item)
                        return
                    break
                # The adapter encodes transport errors as FAILED without raw provider data.
                if job.status == JobStatus.FAILED and job.raw is None:
                    item.update(status='waiting', error='Could not confirm provider status. Resume checks this same job without billing again.')
                    put(item)
                    return
                if job.is_terminal:
                    item['status'] = 'failed'
                    raise ValueError(_friendly_provider_error(job.error or '') or job.error or 'Video generation did not complete')
                time.sleep(3)
            else:
                item.update(status='waiting', error='Still processing. Resume to check the existing job.')
                put(item)
                return
        duration, has_audio, width, height = probe(output)
        item.update(status='complete', path=str(output), duration_s=duration, width=width, height=height, has_audio=has_audio, error=None)
        put(item)
        if item.get('place'):
            place_on_timeline(project, item)
        if item['kind'] == 'export' and (item.get('settings') or {}).get('upscale') and not item.get('upscaled_id'):
            start_export_upscale(project, item)
    except Exception as exc:
        state = 'uncertain' if item.get('status') == 'submitting' else ('waiting' if item.get('provider_id') and item.get('status') != 'failed' else 'failed')
        item.update(status=state, error=str(exc))
        put(item)
    finally:
        with _lock:
            _active.discard(item_id)


def start_export_upscale(project, item):
    """Send a finished export to AI upscale, as its settings asked. The plain
    export stays a complete film whatever happens here, so a refusal is noted
    on the export rather than failing it."""
    from .film_enhance import EnhanceRequest, start
    choice = item['settings']['upscale']
    req = EnhanceRequest(request_id=uuid.uuid5(uuid.NAMESPACE_URL, 'export-upscale:' + item['id']), video_id=item['id'],
                         operation='upscale', start=0, end=item['duration_s'],
                         factor=choice.get('factor', 2), creativity=choice.get('creativity', 0))
    try:
        upscaled = start(project, req, {'export_of': item['id']})
        item.update(upscaled_id=upscaled['id'], upscale_error=None)
    except HTTPException as exc:
        item['upscale_error'] = str(exc.detail)
    put(item)


@router.get('/api/projects/{project}/videos')
def list_videos(project: str):
    session(project)
    # Sound has its own listing: the pages reading this one assume picture.
    return {'items': [public(i) for i in items(project) if i['kind'] != 'audio']}


@router.get('/api/projects/{project}/audio')
def list_audio(project: str):
    session(project)
    return {'items': [public(i) for i in items(project) if i['kind'] == 'audio']}


@router.post('/api/projects/{project}/videos/{item_id}/resume')
def resume(project: str, item_id: str):
    session(project)
    item = get(project, item_id)
    if item.get('backend') == PREVIZ_BACKEND:
        raise HTTPException(409, 'A previz cannot be resumed. Request the previz again.')
    if item['status'] in ('complete', 'failed', 'uncertain'):
        raise HTTPException(409, 'This job cannot be resumed automatically')
    launch(project, item_id)
    return public(item)


@router.get('/api/projects/{project}/film-media/{item_id}/captions.srt')
def media_captions(project: str, item_id: str):
    session(project)
    item = get(project, item_id)
    path = item.get('captions_path')
    if item['status'] != 'complete' or not path or not Path(path).is_file():
        raise HTTPException(404, 'This export has no captions')
    return FileResponse(path, media_type='application/x-subrip', filename=f"{item_id}.srt")


@router.get('/api/projects/{project}/film-media/{item_id}')
def media(project: str, item_id: str, download: bool = False):
    session(project)
    item = get(project, item_id)
    if item['status'] != 'complete' or not item.get('path') or not Path(item['path']).is_file():
        raise HTTPException(404, 'Video is not ready')
    if item['kind'] == 'audio':
        # Served as stored; the type and extension come from what probe_sound measured.
        extension = Path(item['path']).suffix
        return FileResponse(item['path'], media_type=item['media_type'], filename=(item_id+extension) if download else None)
    return FileResponse(item['path'], media_type='video/mp4', filename=(item_id+'.mp4') if download else None)


@router.get('/api/projects/{project}/film-media/{item_id}/waveform')
def waveform(project: str, item_id: str):
    session(project)
    item = get(project, item_id)
    if item['status'] != 'complete' or not item.get('path') or not Path(item['path']).is_file():
        raise HTTPException(404, 'Video is not ready')
    if item_id not in _waveform_cache:
        _waveform_cache[item_id] = [] if item.get('has_audio') is False else extract_waveform(item['path'])
    return {'peaks': _waveform_cache[item_id]}


MAX_UPLOAD_BYTES = 250*1024*1024


async def receive_upload(request, path, limit, too_large):
    """Stream the request body to `path`; 413 with `too_large` once it passes `limit` bytes.

    The caller removes `path` on any failure.
    """
    total = 0
    with path.open('wb') as output:
        async for chunk in request.stream():
            total += len(chunk)
            if total > limit:
                raise HTTPException(413, too_large)
            output.write(chunk)


@router.post('/api/projects/{project}/shots/{shot_id}/upload-video')
async def upload(project: str, shot_id: str, request: Request):
    s = session(project)
    if not any(shot.id == shot_id for scene in s.project.scenes for shot in scene.shots):
        raise HTTPException(404, 'Shot not found')
    item_id = str(uuid.uuid4())
    dest = folder(project)
    dest.mkdir(parents=True, exist_ok=True)
    path = dest / (item_id+'.upload')
    try:
        await receive_upload(request, path, MAX_UPLOAD_BYTES, 'Choose a video smaller than 250 MB')
        try:
            duration, _, width, height = await asyncio.to_thread(probe, path)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        init()
        item = {'id': item_id, 'project': project, 'kind': 'video', 'status': 'queued',
                'shot_id': shot_id, 'duration_s': duration, 'width': width, 'height': height,
                'source_path': str(path), 'created': time.time(), 'model': 'Uploaded clip', 'backend': 'upload', 'offline': False}
        put(item)
        launch(project, item_id)
        return public(item)
    except Exception:
        path.unlink(missing_ok=True)
        raise


@router.post('/api/projects/{project}/audio')
async def upload_audio(project: str, request: Request, name: str = ''):
    """Upload a sound file (the request body) as a finished `kind: 'audio'` item.

    Stored as uploaded, not transcoded: every accepted container plays in a
    browser, and the export decodes the original. The display name comes
    from the `name` query parameter only.
    """
    session(project)
    item_id = str(uuid.uuid4())
    dest = folder(project)
    dest.mkdir(parents=True, exist_ok=True)
    upload, path = dest / (item_id+'.upload'), None
    try:
        await receive_upload(request, upload, MAX_UPLOAD_BYTES, 'Choose a sound file smaller than 250 MB')
        try:
            facts = await asyncio.to_thread(probe_sound, upload)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        path = upload.replace(dest / f"{item_id}.{facts['extension']}")
        init()
        item = {'id': item_id, 'project': project, 'kind': 'audio', 'status': 'complete',
                'name': display_name(name, 'Untitled sound'), 'duration_s': facts['duration_s'],
                'sample_rate': facts['sample_rate'], 'channels': facts['channels'], 'codec': facts['codec'],
                'media_type': facts['media_type'], 'has_audio': True, 'path': str(path),
                'created': time.time(), 'backend': 'upload'}
        put(item)
        return public(item)
    except BaseException:
        # BaseException so a client that disconnects mid-upload leaves no file behind either.
        upload.unlink(missing_ok=True)
        if path is not None:
            path.unlink(missing_ok=True)
        raise


# Export tiers, short-edge pixel height. Kept permissive here (any tier is
# postable) - the frontend narrows the offered choices to what the source
# footage actually supports.
EXPORT_RESOLUTIONS = {'480p': 480, '720p': 720, '1080p': 1080, '1440p': 1440, '4K': 2160}
AUDIO_RATE = 48000


class CutClip(BaseModel):
    # A clip's identity, not its position: two clips can share the same
    # video_id/start/end (the same trim added twice, or an exact split), and
    # a later operation targeting "this specific clip" — regenerate's
    # "Replace this clip" chief among them — needs to find the exact
    # instance it meant rather than the first lookalike. Server-defaulted so
    # a payload saved before this field existed still loads (see read_cut's
    # own backfill for the same reason).
    id: str = Field(default_factory=lambda: uuid.uuid4().hex)
    video_id: str
    start: float = Field(default=0, ge=0, allow_inf_nan=False)
    end: float = Field(gt=0, allow_inf_nan=False)
    mute: bool = False


class CutRequest(BaseModel):
    clips: list[CutClip] = Field(max_length=200)
    aspect_ratio: str = '16:9'
    fit: Literal['contain', 'cover'] = 'contain'
    resolution: Literal['480p', '720p', '1080p', '1440p', '4K'] = '720p'


def validate_cut(project, cut):
    if cut.aspect_ratio not in ('16:9', '9:16', '1:1'):
        raise HTTPException(400, 'Choose landscape, portrait or square')
    for clip in cut.clips:
        item = get(project, clip.video_id)
        if item['kind'] != 'video' or item['status'] != 'complete':
            raise HTTPException(400, 'Choose a completed video')
        if clip.end <= clip.start or clip.end > item['duration_s'] + .05:
            raise HTTPException(400, 'Trim must be within the video duration')


def legacy_cut_payload(conn, project):
    """The stored legacy cut, or None if this film never saved one."""
    row = conn.execute('SELECT payload FROM film_cuts WHERE project=?', (project,)).fetchone()
    if not row:
        return None
    payload = json.loads(row[0])
    # A cut saved before clip ids existed gets stable ids right here,
    # on first read, persisted immediately rather than handed out fresh
    # on every call — a job (e.g. a regenerate request) can span a
    # reload, and matching it back to its clip later needs that clip's
    # id to still be what it was when the job was submitted.
    migrated = False
    for clip in payload.get('clips', []):
        if 'id' not in clip:
            clip['id'] = uuid.uuid4().hex
            migrated = True
    if migrated:
        conn.execute('UPDATE film_cuts SET payload=? WHERE project=?', (json.dumps(payload), project))
    return payload


@router.get('/api/projects/{project}/cut')
def read_cut(project: str):
    session(project)
    init()
    from .sequences import LEGACY_ORIGINS, latest, write_transaction
    stored = latest(project)
    # The old editor reads back exactly what it wrote while the film's latest
    # revision came from that row (a legacy save, or the migration of it);
    # once the new editor has changed the film, this is the lossy legacy
    # projection of the latest sequence instead, so both editors show one film.
    if stored is not None and stored.origin not in LEGACY_ORIGINS:
        return to_legacy_cut(stored.sequence)
    # A write transaction because the id backfill may write, and must not
    # interleave with a migration that reads the same row.
    with write_transaction() as conn:
        payload = legacy_cut_payload(conn, project)
    if payload is not None:
        return payload
    # A film nobody has edited starts in its pipeline's shape (9:16 for a
    # marketing video or micro drama, 16:9 for a film).
    from .. import formats
    return {'clips': [], 'aspect_ratio': formats.of_brief(session(project).creative_brief).aspect_ratio}


@router.put('/api/projects/{project}/cut')
def save_cut(project: str, req: CutRequest):
    session(project)
    validate_cut(project, req)
    payload = req.model_dump(exclude_defaults=True)
    payload['clips'] = [c.model_dump() for c in req.clips]
    payload['aspect_ratio'] = req.aspect_ratio
    init()
    from .sequences import record_legacy_save, write_transaction
    with write_transaction() as conn:
        record_legacy_save(conn, project, payload)
        conn.execute('INSERT INTO film_cuts VALUES (?,?) ON CONFLICT(project) DO UPDATE SET payload=excluded.payload', (project, json.dumps(payload)))
    return payload


def story_shot_of_media(item):
    """The storyboard shot a video plays when no one has said: the shot it was
    made from, unless it extends or bridges another clip (those are filed under
    the clip they started from, which is not the moment they show)."""
    if not item or item.get('extension') or item.get('connect_of') or item.get('end_frame_id'):
        return ''
    return item.get('shot_id') or ''


def overlay_for(project, sequence, subtitles=False):
    """Captions and CTA card for this export (overlays.plan). A film has none,
    unless `subtitles` asks for its spoken lines (overlays.film_subtitles)."""
    from . import overlays
    s = session(project)
    shots = {shot.id: shot for scene in s.project.scenes for shot in scene.shots}

    def item_of(media_id):
        try:
            return get(project, media_id)
        except HTTPException:
            return None

    def shot_of_media(media_id):
        return shots.get((item_of(media_id) or {}).get('shot_id'))
    planned = overlays.plan(s.creative_brief, sequence, shot_of_media)
    if planned or not subtitles:
        return planned
    return overlays.film_subtitles(sequence, lambda clip: shots.get(clip.story_shot or story_shot_of_media(item_of(clip.take.media_id))))


# Encoder quality for an export: (x264 preset, CRF). Lower CRF keeps more
# detail and makes a bigger file; a slower preset packs it tighter.
EXPORT_QUALITY = {'standard': ('fast', 23), 'high': ('medium', 18), 'best': ('slow', 14)}
UPSCALE_MAX_SECONDS = 300


class ExportUpscale(BaseModel):
    factor: Literal[1.5, 2, 2.5, 3] = 2
    creativity: Literal[0, 1] = 0


class ExportRequest(BaseModel):
    """Settings chosen in the export dialog. Size, shape and fit are the
    sequence's canvas (set_canvas), so the export matches what the editor shows."""
    quality: Literal['standard', 'high', 'best'] = 'standard'
    upscale: ExportUpscale | None = None
    # A film's spoken lines burnt in, with a subtitle file (overlays.film_subtitles).
    subtitles: bool = False


@router.post('/api/projects/{project}/exports')
def create_export(project: str, captions: bool = True, req: ExportRequest | None = None):
    session(project)
    req = req or ExportRequest()
    from .sequences import current, media_problems
    stored = current(project)
    sequence = stored.sequence
    if not sequence.primary:
        raise HTTPException(400, 'Add at least one clip to the final edit')
    problems = media_problems(project, sequence)
    if problems:
        raise HTTPException(400, '; '.join(problems))
    if req.upscale:
        from .film_enhance import options as enhance_options
        status = enhance_options(project)
        if not status['upscale_configured']:
            raise HTTPException(400, 'Connect OpenRouter in Settings to upscale with AI')
        if not status['storage_ready']:
            raise HTTPException(400, 'Connect media storage in Settings to upscale with AI')
        seconds = float(Fraction(duration(sequence) * sequence.rate.den, sequence.rate.num))
        if seconds > UPSCALE_MAX_SECONDS:
            raise HTTPException(400, f'AI upscale takes films up to {UPSCALE_MAX_SECONDS // 60} minutes; this one is {seconds:.0f} seconds')
    # `cut` is the legacy projection, kept because stored items are read back
    # by code that knows only that shape; export renders `sequence`.
    item = {'id': str(uuid.uuid4()), 'project': project, 'kind': 'export', 'status': 'queued',
            'cut': to_legacy_cut(sequence), 'sequence': sequence.to_dict(), 'sequence_revision': stored.revision,
            'created': time.time(), 'settings': req.model_dump(mode='json')}
    overlay = overlay_for(project, sequence, req.subtitles) if captions else None
    if overlay:
        item['overlay'] = overlay
    put(item)
    launch(project, item['id'])
    return public(item)


def canvas_filter(w, h, fit='contain'):
    if fit == 'cover':
        return f'scale={w}:{h}:force_original_aspect_ratio=increase:force_divisible_by=2,crop={w}:{h},setsar=1'
    return f'scale={w}:{h}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1'


def canvas_size(aspect_ratio, resolution):
    short = EXPORT_RESOLUTIONS[resolution]
    long = short * 16 // 9
    return {'16:9': (long, short), '9:16': (short, long), '1:1': (short, short)}[aspect_ratio]


def sample_at(frame, rate):
    """The audio sample where sequence frame `frame` begins, rounded half up
    (the rounding proxy.build_proxy uses for its sample count)."""
    return math.floor(Fraction(frame * AUDIO_RATE * rate.den, rate.num) + Fraction(1, 2))


def clip_render_args(source_path, has_audio, clip, rate, size, fit, source_sample, samples, part, part_audio, overlays=(),
                     quality='standard', transition=None, dissolve_from=None):
    """ffmpeg arguments rendering one primary clip: exactly `clip.length` frames
    of H.264 at `part`, and exactly `samples` frames of raw 48 kHz stereo
    float audio at `part_audio`.

    Frames are chosen the way proxy.build_proxy chooses them: the source is
    resampled to the sequence rate from t=0, then frames [source_in,
    source_out) of that are kept, so the export shows exactly the frames the
    editor showed from the proxy. Resampling from t=0 decodes everything
    before source_in; acceptable while sources are short generated clips.
    tpad clones the last frame so a range that runs past the end of the
    source holds that frame instead of coming out short.

    `overlays` are the video-lane layers over this clip, bottom first (see
    `clip_overlays`); each covers the picture for its frames, dissolving in
    and out over its fades.

    `transition` is this clip's entry from `transition_spans`: frames fading
    from black at the head, to black at the tail (picture and sound), and
    frames of dissolve at the head. A dissolve needs `dissolve_from`, the
    path and source_out frame of the clip before: its picture continues past
    that cut (holding its last frame if the source ends) and cross-fades into
    this clip, so this clip keeps exactly its own length.
    """
    take = clip.take
    w, h = size
    video = (f'[0:v:0]fps=fps={rate.num}/{rate.den}:start_time=0,tpad=stop_mode=clone:stop={take.source_out},'
             f'trim=start_frame={take.source_in}:end_frame={take.source_out},setpts=PTS-STARTPTS,'
             f'{canvas_filter(w, h, fit)},format=yuv420p[v]')
    audio_format = f'aformat=sample_fmts=flt:sample_rates={AUDIO_RATE}:channel_layouts=stereo'
    if has_audio and not clip.mute:
        inputs = ['-i', str(source_path)]
        end = source_sample + samples
        audio = (f'[0:a:0]aresample={AUDIO_RATE}:async=1:first_pts=0,{audio_format},'
                 f'apad=whole_len={end},atrim=start_sample={source_sample}:end_sample={end},asetpts=PTS-STARTPTS')
        if clip.gain_db:
            audio += f',volume={clip.gain_db:.6f}dB'
        audio += '[a]'
    else:
        inputs = ['-i', str(source_path), '-f', 'lavfi', '-i', f'anullsrc=r={AUDIO_RATE}:cl=stereo']
        audio = f'[1:a]{audio_format},atrim=end_sample={samples}[a]'
    if overlays:
        video = video.replace(',format=yuv420p[v]', ',format=yuv420p[b0]')
        first_input = sum(1 for arg in inputs if arg == '-i')
        for number, layer in enumerate(overlays):
            inputs += ['-i', str(layer.path)]
            video += f';{overlay_filter(first_input + number, layer, rate, w, h, fit)}[o{number}]'
            video += f';[b{number}][o{number}]overlay=eof_action=pass:format=auto[b{number + 1}]'
        video += f';[b{len(overlays)}]format=yuv420p[v]'
    spans = transition or {}
    fade_in, fade_out, dissolve = spans.get('fade_in', 0), spans.get('fade_out', 0), spans.get('dissolve', 0) if dissolve_from else 0
    if fade_in or fade_out or dissolve:
        video = video[:-len('[v]')] + '[pv]'
        if dissolve:
            other_path, other_out = dissolve_from
            index = sum(1 for arg in inputs if arg == '-i')
            inputs += ['-i', str(other_path)]
            video += (f';[{index}:v:0]fps=fps={rate.num}/{rate.den}:start_time=0,tpad=stop_mode=clone:stop={other_out + dissolve},'
                      f'trim=start_frame={other_out}:end_frame={other_out + dissolve},setpts=PTS-STARTPTS,'
                      f'{canvas_filter(w, h, fit)},format=yuv420p[dv]'
                      f';[dv][pv]xfade=transition=fade:duration={float(Fraction(dissolve * rate.den, rate.num)):.6f}:offset=0[xv]')
            label = 'xv'
        else:
            label = 'pv'
        chain = []
        if fade_in:
            chain.append(f'fade=t=in:s=0:n={fade_in}')
        if fade_out:
            # ffmpeg reaches black at frame s+n: end exactly on the clip's last frame.
            steps = max(1, fade_out - 1)
            chain.append(f'fade=t=out:s={take.length - fade_out}:n={steps}')
        video += f';[{label}]{",".join(chain) or "null"},format=yuv420p[v]'
        sound = []
        if fade_in:
            sound.append(f'afade=t=in:ss=0:ns={max(1, min(samples, sample_at(fade_in, rate)))}')
        if fade_out:
            out = max(1, min(samples, sample_at(fade_out, rate)))
            sound.append(f'afade=t=out:ss={samples - out}:ns={out}')
        if sound:
            audio = audio[:-len('[a]')] + ',' + ','.join(sound) + '[a]'
    preset, crf = EXPORT_QUALITY.get(quality, EXPORT_QUALITY['standard'])
    return [*inputs, '-filter_complex', f'{video};{audio}',
            '-map', '[v]', '-frames:v', str(take.length), '-c:v', 'libx264', '-preset', preset, '-crf', str(crf), '-pix_fmt', 'yuv420p',
            '-f', 'mp4', str(part),
            '-map', '[a]', '-c:a', 'pcm_f32le', '-f', 'f32le', str(part_audio)]


# Lane kinds mixed into the soundtrack. `video` lanes are picture: AI edit
# layers composited over the clips under them (see `clip_overlays`), silent.
MIXED_LANE_KINDS = ('music', 'dialogue', 'effects')


class Overlay:
    """The part of one video-lane clip that lies over one primary clip.

    `cut_from`/`cut_to` are frames into the lane clip (0 = its first frame)
    and `offset` the frame into the primary clip where that part begins.
    Fades are the lane clip's own, so a layer cut by a clip boundary keeps
    the opacity it has at that point.
    """
    __slots__ = ('path', 'clip', 'cut_from', 'cut_to', 'offset')

    def __init__(self, path, clip, cut_from, cut_to, offset):
        self.path, self.clip, self.cut_from, self.cut_to, self.offset = path, clip, cut_from, cut_to, offset

    def __repr__(self):
        return f'Overlay({self.clip.id!r}, {self.cut_from}-{self.cut_to} at {self.offset})'


def video_layers(sequence):
    """Visible video-lane clips as (lane clip, timeline start), bottom lane first."""
    return [(clip, lane_clip_start(sequence, clip.id))
            for lane in sequence.lanes if lane.kind == 'video'
            for clip in lane.clips if not clip.mute]


def clip_overlays(layers, position, length, path_of):
    """The parts of `layers` over the primary clip at frames [position, position + length)."""
    result = []
    for clip, start in layers:
        a, b = max(start, position), min(start + clip.length, position + length)
        if a < b:
            result.append(Overlay(path_of(clip.media_id), clip, a - start, b - start, a - position))
    return result


def overlay_filter(index, layer, rate, w, h, fit):
    """Filter chain turning input `index` into one overlay, timed to its place in the clip.

    Frames are picked the way a primary clip's are (resampled to the
    sequence rate from t=0, then [source_in, source_out)), fitted to the same
    canvas, given alpha fades over the lane clip's whole length, cut to the
    part over this clip, and delayed to `offset` frames into it.
    """
    clip = layer.clip
    chain = (f'[{index}:v:0]fps=fps={rate.num}/{rate.den}:start_time=0,tpad=stop_mode=clone:stop={clip.source_out},'
             f'trim=start_frame={clip.source_in}:end_frame={clip.source_out},setpts=PTS-STARTPTS,'
             f'{canvas_filter(w, h, fit)},format=yuva420p')
    if clip.fade_in:
        chain += f',fade=t=in:s=0:n={clip.fade_in}:alpha=1'
    if clip.fade_out:
        chain += f',fade=t=out:s={clip.length - clip.fade_out}:n={clip.fade_out}:alpha=1'
    chain += f',trim=start_frame={layer.cut_from}:end_frame={layer.cut_to}'
    chain += f',setpts=PTS-STARTPTS+{layer.offset * rate.den}/{rate.num}/TB'
    return chain
# Raw audio between ffmpeg runs: 48 kHz, stereo, 32-bit float, interleaved.
SAMPLE_BYTES = 2 * 4
_COPY_CHUNK = 1024 * 1024
# The ceiling of the final limiter, -1 dBFS. Not 0 dBFS because the AAC encode
# after it overshoots the peaks it is given: a sine limited to exactly 0 dBFS
# decodes with peaks above full scale, one limited to -1 dBFS stays below it.
LIMIT_DB = -1.0
# alimiter is a look-ahead limiter: it only reduces gain when a peak in its
# 5 ms look-ahead would pass the ceiling, then recovers over 50 ms. Audio whose
# peaks stay at or below the ceiling passes through with gain exactly 1, sample
# for sample. level=0 turns off its automatic make-up gain (on by default, which
# would raise quiet audio to the ceiling); latency=1 removes its 5 ms look-ahead
# delay, so the output stays aligned with the picture and has the same length.
LIMITER = f'alimiter=limit={10 ** (LIMIT_DB / 20):.6f}:attack=5:release=50:asc=0:level=0:latency=1'


def _raw_audio_input(path):
    return ['-f', 'f32le', '-ar', str(AUDIO_RATE), '-ac', '2', '-i', str(path)]


def append_raw(bus, part, samples):
    """Append a rendered raw audio part to an open bus file, streamed, then delete it.

    The part must hold exactly `samples` stereo float samples; anything else
    means ffmpeg did not produce what the arguments asked for.
    """
    if part.stat().st_size != samples * SAMPLE_BYTES:
        raise ValueError('Video processing failed: a clip came out with the wrong audio length.')
    with part.open('rb') as source:
        shutil.copyfileobj(source, bus, _COPY_CHUNK)
    part.unlink()


def write_silence(bus, samples):
    """Append `samples` stereo float samples of silence (all-zero bytes, IEEE 0.0)."""
    remaining = samples * SAMPLE_BYTES
    zeros = bytes(min(remaining, _COPY_CHUNK))
    while remaining:
        chunk = min(remaining, len(zeros))
        bus.write(zeros[:chunk])
        remaining -= chunk


def lane_clip_render_args(source_path, channels, clip, rate, start, samples, kept, out):
    """ffmpeg arguments rendering one lane clip to exactly `kept` samples of raw
    48 kHz stereo float audio at `out`.

    `start` is the timeline frame the clip begins at and `samples` its full
    length in samples (from the sample where frame `start` begins to the one
    where frame `start + length` begins); `kept` <= `samples` is how much of
    that lies inside the film. The source is cut exactly as a primary clip's
    audio is (see `clip_render_args`): samples [sample_at(source_in),
    sample_at(source_in) + samples) of the source resampled from t=0, padded
    with silence where the source runs out. Then gain, then linear fades over
    the samples of the first `fade_in` and last `fade_out` timeline frames of
    the whole clip, then the cut at `kept`, so a clip cut by the end of the
    film keeps the fade level it had at that point.
    """
    source_first = sample_at(clip.source_in, rate)
    source_end = source_first + samples
    head = sample_at(start, rate)
    fade_in = sample_at(start + clip.fade_in, rate) - head
    fade_out = head + samples - sample_at(start + clip.length - clip.fade_out, rate)
    chain = [f'[0:a:0]aresample={AUDIO_RATE}:async=1:first_pts=0']
    if channels == 1:
        # aformat would upmix mono to stereo at -3 dB per side; a mono
        # recording should play at its own level in both channels.
        chain.append('pan=stereo|c0=c0|c1=c0')
    chain += [f'aformat=sample_fmts=flt:sample_rates={AUDIO_RATE}:channel_layouts=stereo',
              f'apad=whole_len={source_end}',
              f'atrim=start_sample={source_first}:end_sample={source_end}',
              'asetpts=PTS-STARTPTS']
    if clip.gain_db:
        chain.append(f'volume={clip.gain_db:.6f}dB')
    if fade_in:
        chain.append(f'afade=t=in:ss=0:ns={fade_in}:curve=tri')
    if fade_out:
        chain.append(f'afade=t=out:ss={samples - fade_out}:ns={fade_out}:curve=tri')
    chain.append(f'atrim=end_sample={kept}')
    return ['-i', str(source_path), '-filter_complex', ','.join(chain) + '[a]',
            '-map', '[a]', '-c:a', 'pcm_f32le', '-f', 'f32le', str(out)]


def render_lane(sequence, lane, total, source_of, temp, index):
    """Render one audio lane to a raw bus of exactly `total` samples; None if silent.

    Clips in a lane never overlap (the model refuses that), so the bus is
    built by appending: silence up to each clip's first sample, then the
    clip. Every position is `sample_at` of an absolute timeline frame, so no
    rounding accumulates along the lane. `source_of(media_id)` is that
    media's (path, channel count of its sound, None if it has none).
    """
    rate = sequence.rate
    placed = []
    for clip in lane.clips:
        if clip.mute:
            continue
        start = lane_clip_start(sequence, clip.id)
        first = sample_at(start, rate)
        if first >= total:
            continue  # starts at or after the end of the film
        path, channels = source_of(clip.media_id)
        if channels is None:
            continue  # a video without sound contributes silence
        placed.append((first, start, clip, path, channels))
    if not placed:
        return None
    placed.sort(key=lambda entry: entry[0])
    bus_path, position = temp / f'lane{index}.f32', 0
    with bus_path.open('wb') as bus:
        for number, (first, start, clip, path, channels) in enumerate(placed):
            samples = sample_at(start + clip.length, rate) - first
            kept = min(first + samples, total) - first
            write_silence(bus, first - position)
            part = temp / f'lane{index}-{number}.f32'
            run_ffmpeg(lane_clip_render_args(path, channels, clip, rate, start, samples, kept, part))
            append_raw(bus, part, kept)
            position = first + kept
        write_silence(bus, total - position)
    return bus_path


def lane_sources(project):
    """media_id -> (path, sound channel count or None), each file measured once per export."""
    known = {}

    def source_of(media_id):
        if media_id not in known:
            path = get(project, media_id)['path']
            known[media_id] = (path, sound_channels(path))
        return known[media_id]
    return source_of


def final_mix_args(manifest, primary_bus, lane_buses, output):
    """Join the video parts and encode the soundtrack once.

    The primary bus and every lane bus hold exactly the film's sample count.
    amix with normalize=0 sums them at unity (its default divides by the
    number of inputs); the limiter is the last step before the AAC encode.
    """
    buses = [primary_bus, *lane_buses]
    inputs = [arg for bus in buses for arg in _raw_audio_input(bus)]
    if lane_buses:
        labels = ''.join(f'[{n}:a]' for n in range(1, len(buses) + 1))
        graph = f'{labels}amix=inputs={len(buses)}:normalize=0:duration=first,{LIMITER}[a]'
    else:
        graph = f'[1:a]{LIMITER}[a]'
    return ['-f', 'concat', '-safe', '1', '-i', str(manifest), *inputs, '-filter_complex', graph,
            '-map', '0:v:0', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k',
            '-movflags', '+faststart', str(output)]


def export_sequence(item, output):
    """Render the sequence snapshot in an export item, frame-exactly.

    Each primary clip is rendered to a video part and a raw audio part. The
    video parts are joined without re-encoding; the raw audio parts are
    joined byte for byte into the primary bus. Each clip's audio runs from the
    sample where its first frame starts to the sample where the next clip's
    starts, both counted from the start of the film, so rounding never
    accumulates and audio cannot drift from the picture however long the film.

    Visible clips in video lanes (AI edit layers) are composited over the
    primary clips under them as each clip is rendered (`clip_overlays`).

    Each music, dialogue or effects lane with something audible is rendered
    the same way to its own bus of exactly the film's sample count (see
    `render_lane`), so lane audio past the end of the film is cut there. The
    buses are summed and limited by ffmpeg in the one final run that encodes
    AAC (see `final_mix_args`): nothing is held in memory here, and at most
    1 + MAX_LANES inputs reach that run however many lane clips there are.
    """
    sequence = Sequence.from_dict(item['sequence'])
    rate, canvas = sequence.rate, sequence.canvas
    size = canvas_size(canvas.aspect_ratio, canvas.resolution)
    total = sample_at(duration(sequence), rate)
    temp = output.parent / (item['id']+'_parts')
    temp.mkdir(exist_ok=True)
    try:
        audio, parts, sources, position = temp / 'audio.f32', [], {}, 0
        layers = video_layers(sequence)
        spans = transition_spans(sequence)

        def layer_path(media_id):
            return get(item['project'], media_id)['path']

        with audio.open('wb') as pcm:
            for index, clip in enumerate(sequence.primary):
                media_id = clip.take.media_id
                if media_id not in sources:
                    path = get(item['project'], media_id)['path']
                    sources[media_id] = (path, probe(path)[1])
                path, has_audio = sources[media_id]
                first, last = sample_at(position, rate), sample_at(position + clip.length, rate)
                overlays = clip_overlays(layers, position, clip.length, layer_path)
                position += clip.length
                part, part_audio = temp / f'{index}.mp4', temp / f'{index}.f32'
                before = sequence.primary[index - 1] if index else None
                dissolve_from = (get(item['project'], before.take.media_id)['path'], before.take.source_out) \
                    if before is not None and spans[index]['dissolve'] else None
                run_ffmpeg(clip_render_args(path, has_audio, clip, rate, size, canvas.fit,
                                            sample_at(clip.take.source_in, rate), last - first, part, part_audio,
                                            overlays, quality=(item.get('settings') or {}).get('quality', 'standard'),
                                            transition=spans[index], dissolve_from=dissolve_from))
                append_raw(pcm, part_audio, last - first)
                parts.append(part)
        source_of = lane_sources(item['project'])
        lanes = [render_lane(sequence, lane, total, source_of, temp, index)
                 for index, lane in enumerate(sequence.lanes) if lane.kind in MIXED_LANE_KINDS]
        manifest = temp / 'clips.txt'
        manifest.write_text(''.join(f"file '{p.name}'\n" for p in parts))
        run_ffmpeg(final_mix_args(manifest, audio, [bus for bus in lanes if bus is not None], output))
        if item.get('overlay'):
            from . import overlays
            captions = output.with_suffix('.srt')
            captions.write_text(overlays.srt(item['overlay']), encoding='utf-8')
            item['captions_path'] = str(captions)
            note = overlays.burn(item['overlay'], output, size, temp / 'text',
                                 EXPORT_QUALITY.get((item.get('settings') or {}).get('quality'), EXPORT_QUALITY['standard']))
            if note:
                item['overlay_note'] = note
    finally:
        shutil.rmtree(temp, ignore_errors=True)


def export_movie(item, output):
    if item.get('sequence') is not None:
        return export_sequence(item, output)
    # Export items created before sequences existed hold only a legacy cut.
    w, h = canvas_size(item['cut']['aspect_ratio'], item['cut'].get('resolution', '720p'))
    temp = output.parent / (item['id']+'_parts')
    temp.mkdir(exist_ok=True)
    try:
        parts = []
        for index, clip in enumerate(item['cut']['clips']):
            source = get(item['project'], clip['video_id'])
            _, has_audio, _, _ = probe(source['path'])
            part = temp / f'{index}.mp4'
            length = clip['end'] - clip['start']
            args = ['-ss', str(clip['start']), '-i', source['path']]
            if clip['mute'] or not has_audio:
                args += ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo']
            args += ['-t', str(length), '-map', '0:v:0', '-map', '1:a:0' if clip['mute'] or not has_audio else '0:a:0',
                     '-vf', canvas_filter(w, h, item['cut'].get('fit', 'contain')),
                     '-r', '24', '-c:v', 'libx264', '-preset', 'fast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-ac', '2', str(part)]
            run_ffmpeg(args)
            parts.append(part)
        manifest = temp / 'clips.txt'
        manifest.write_text(''.join(f"file '{p.name}'\n" for p in parts))
        run_ffmpeg(['-f', 'concat', '-safe', '1', '-i', str(manifest), '-c:v', 'copy', '-af', 'aresample=async=1:first_pts=0', '-c:a', 'aac', '-movflags', '+faststart', str(output)])
    finally:
        shutil.rmtree(temp, ignore_errors=True)


def recover():
    init()
    with db() as conn:
        pending = [json.loads(r[0]) for r in conn.execute('SELECT payload FROM film_items')]
    for item in pending:
        if item.get('backend') == PREVIZ_BACKEND:
            # Rendered locally by previz.py, never by a provider: `work` must not
            # see it, and a render the restart cut off is not resumed.
            if item['status'] not in TERMINAL:
                item.update(status='failed', error=PREVIZ_INTERRUPTED)
                put(item)
        elif item['status'] == 'submitting':
            item.update(status='uncertain', error='The app restarted during submission. Check provider history before generating again.')
            put(item)
        elif item['status'] in ('queued', 'running'):
            launch(item['project'], item['id'])

@router.get('/api/projects/{project}/video-drafts')
def video_drafts(project: str):
    session(project)
    init()
    with db() as conn:
        conn.execute('CREATE TABLE IF NOT EXISTS film_video_drafts (project TEXT, shot TEXT, payload TEXT, PRIMARY KEY(project,shot))')
        return {r[0]: json.loads(r[1]) for r in conn.execute('SELECT shot,payload FROM film_video_drafts WHERE project=?', (project,))}


@router.put('/api/projects/{project}/video-drafts')
def save_video_draft(project: str, req: VideoRequest):
    video_drafts(project)
    s = session(project)
    if not any(shot.id == req.shot_id for scene in s.project.scenes for shot in scene.shots):
        raise HTTPException(404, 'Shot not found')
    payload = req.model_dump(mode='json')
    payload.pop('request_id')
    with db() as conn:
        conn.execute('INSERT INTO film_video_drafts VALUES (?,?,?) ON CONFLICT(project,shot) DO UPDATE SET payload=excluded.payload', (project, req.shot_id, json.dumps(payload)))
    return payload
