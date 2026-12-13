"""Editing proxies: a small, uniform copy of every source video for the editor.

Sources arrive with arbitrary frame rates, codecs, keyframe spacing and
sometimes no audio, so the browser cannot seek them quickly or play them
back-to-back without stutter. A proxy fixes all of that in one transcode:

* constant frame rate, exactly the requested rational rate;
* H.264 yuv420p, even dimensions, short edge at most 540, no B-frames;
* a keyframe every half second, so any frame is a short decode away;
* AAC 48 kHz stereo always present (silence when the source has none),
  trimmed to the video length, so every proxy has the same track layout and
  proxies can be concatenated or appended to one MediaSource.

Proxies and filmstrips are cached under ``film_media/proxies/`` next to a
JSON sidecar recording the source size and mtime they were built from; a
changed source makes them stale. Proxy builds run on a daemon thread.
"""
from __future__ import annotations

import json
import logging
import math
import os
import re
import subprocess
import threading
import uuid
from dataclasses import asdict, dataclass
from fractions import Fraction
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse, JSONResponse

from .film_workflow import folder, get, run_child, session, stopping

router = APIRouter()
log = logging.getLogger(__name__)

SHORT_EDGE = 540
FILMSTRIP_TILE_HEIGHT = 90
AUDIO_RATE = 48000
MIN_RATE, MAX_RATE = 1, 120
# Bump when the encoding settings change so every cached proxy is rebuilt.
PROXY_VERSION = 1
FILMSTRIP_TIMEOUT_S = 60
PROXY_TIMEOUT_S = 1800

_lock = threading.Lock()
_building: set[str] = set()
# Proxy stem -> (source key it failed for, human message). In memory only:
# a restart, a changed source or an explicit retry clears it.
_failed: dict[str, tuple[tuple, str]] = {}

_RATE_RE = re.compile(r'^([0-9]{1,6})(?:/([0-9]{1,6}))?$')
_ID_RE = re.compile(r'^[A-Za-z0-9_-]{1,64}$')


@dataclass(frozen=True)
class SourceFacts:
    """What a source video actually is, measured from the file.

    ``width``/``height`` are display dimensions: rotation metadata and a
    non-square sample aspect ratio are applied, because that is what the
    proxy (and the viewer) sees. ``duration`` is the video stream's duration.
    ``rate_num``/``rate_den`` is the average frame rate, (0, 1) if unknown.
    """
    duration: float
    width: int
    height: int
    has_audio: bool
    rate_num: int
    rate_den: int
    frames: int


def _ratio(text):
    """'30000/1001' -> Fraction, or None for missing, zero or malformed values."""
    try:
        num, _, den = str(text).partition('/')
        value = Fraction(int(num), int(den or 1))
    except (ValueError, ZeroDivisionError):
        return None
    return value if value > 0 else None


def _seconds(value):
    try:
        if isinstance(value, str) and ':' in value:  # Matroska tag: 00:00:02.000000000
            h, m, s = value.split(':')
            value = int(h) * 3600 + int(m) * 60 + float(s)
        value = float(value)
    except (TypeError, ValueError):
        return None
    return value if math.isfinite(value) and value > 0 else None


def _int(value):
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0


def source_facts(path) -> SourceFacts:
    """Measure duration, display size, audio, average rate and frame count.

    Frame count is the number of video packets the demuxer actually reads
    (``ffprobe -count_packets``), not the container's ``nb_frames`` field:
    Matroska and WebM do not store one at all, and edited or remuxed MP4s
    can carry a stale one. In MP4/MOV/MKV/WebM every video packet is one
    frame, and counting packets only demuxes (no decode), so it is exact and
    cheap. ``nb_frames`` and then duration x rate are fallbacks for the rare
    file where packet counting yields nothing.

    Variable-frame-rate sources report their true average rate; a missing
    rate is derived from frames / duration. Raises ValueError for a file with
    no readable video stream or no positive duration.
    """
    try:
        result = run_child(['ffprobe', '-v', 'error', '-count_packets', '-show_streams', '-show_format',
                            '-of', 'json', str(path)], capture_output=True, text=True, timeout=60, check=True)
        data = json.loads(result.stdout)
        streams = data.get('streams') or []
        video = next(s for s in streams if s.get('codec_type') == 'video')
    except (OSError, ValueError, StopIteration, subprocess.SubprocessError) as exc:
        raise ValueError('This file is not a readable video.') from exc

    rate = _ratio(video.get('avg_frame_rate')) or _ratio(video.get('r_frame_rate'))
    frames = _int(video.get('nb_read_packets')) or _int(video.get('nb_frames'))
    duration = (_seconds(video.get('duration')) or _seconds((video.get('tags') or {}).get('DURATION'))
                or _seconds((data.get('format') or {}).get('duration')))
    if duration is None and frames and rate:
        duration = float(frames / rate)
    if duration is None:
        raise ValueError('This video has no measurable duration.')
    if not frames:
        frames = max(1, round(duration * float(rate))) if rate else 0
    if not frames:
        raise ValueError('This video has no readable frames.')
    if rate is None:
        rate = Fraction(frames / duration).limit_denominator(1001)

    width, height = _int(video.get('width')), _int(video.get('height'))
    if width <= 0 or height <= 0:
        raise ValueError('This video has no readable picture size.')
    sar = _ratio((video.get('sample_aspect_ratio') or '1:1').replace(':', '/'))
    if sar and sar != 1:
        width = max(1, round(width * sar))
    rotation = 0
    for side in video.get('side_data_list') or []:
        if 'rotation' in side:
            rotation = _int(side['rotation'])
    rotation = rotation or _int((video.get('tags') or {}).get('rotate'))
    if rotation % 180:
        width, height = height, width

    has_audio = any(s.get('codec_type') == 'audio' and _int(s.get('channels')) > 0 for s in streams)
    return SourceFacts(duration=duration, width=width, height=height, has_audio=has_audio,
                       rate_num=rate.numerator, rate_den=rate.denominator, frames=frames)


def proxy_frame_count(duration, rate_num, rate_den):
    """Source duration quantised to the proxy rate: round half up, at least 1 frame.

    E.g. 2.002 s (60 frames at 29.97) at 24 fps -> 48.048 -> 48;
    a 1/48 s remainder at 24 fps (exactly half a frame) rounds up.
    """
    exact = Fraction(duration) * Fraction(rate_num, rate_den)
    return max(1, math.floor(exact + Fraction(1, 2)))


def proxy_dimensions(width, height, short_edge=SHORT_EDGE):
    """Even (width, height) with the short edge at most ``short_edge``.

    Never upscales: a source smaller than ``short_edge`` keeps its size,
    rounded down to even for yuv420p. The long edge keeps the aspect ratio,
    rounded to the nearest even number.
    """
    short, long_ = min(width, height), max(width, height)
    target = max(2, min(short_edge, short) // 2 * 2)
    scaled = max(2, round(long_ * target / short / 2) * 2)
    return (target, scaled) if width <= height else (scaled, target)


def filmstrip_tiles(duration):
    """One tile per second of footage, rounded half up, between 1 and 60."""
    return max(1, min(60, math.floor(duration + 0.5)))


def filmstrip_tile_width(width, height, tile_height=FILMSTRIP_TILE_HEIGHT):
    """Tile width for a source of this display aspect, even, at least 2."""
    return max(2, round(tile_height * width / height / 2) * 2)


def gop_frames(rate_num, rate_den):
    """Keyframe interval in frames: half a second, at least 1.

    All-intra would make every seek a single-frame decode but roughly
    triples the file size. Half a second (12 frames at 24 fps, 15 at 29.97)
    bounds a seek to at most G-1 extra decoded frames at 540p, which a
    browser decodes in a few milliseconds, at a fraction of the size.
    """
    return max(1, math.floor(Fraction(rate_num, rate_den) / 2 + Fraction(1, 2)))


def _run(args, timeout):
    """Run ffmpeg with an argument list; raise ValueError with a short message on failure."""
    try:
        result = run_child(['ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error', '-y', *args],
                           capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired as exc:
        raise ValueError('Preparing this clip for editing took too long.') from exc
    if result.returncode:
        log.error('ffmpeg failed: %s', result.stderr[-2000:])
        raise ValueError('Preparing this clip for editing failed.')


def build_proxy(source_path, out_path, rate_num, rate_den, short_edge=SHORT_EDGE, facts=None):
    """Transcode ``source_path`` into an editing proxy at ``out_path`` (one ffmpeg run).

    Written to a temporary name in the same directory and renamed into
    place, so a half-written file is never visible at ``out_path``.
    Returns a dict describing the proxy (frames, size, rate, source facts).
    """
    facts = facts or source_facts(source_path)
    out_path = Path(out_path)
    frames = proxy_frame_count(facts.duration, rate_num, rate_den)
    width, height = proxy_dimensions(facts.width, facts.height, short_edge)
    gop = gop_frames(rate_num, rate_den)
    # Audio is cut to exactly the video's length (rounded to a sample) so
    # back-to-back proxies do not drift against each other.
    samples = math.floor(Fraction(frames * rate_den * AUDIO_RATE, rate_num) + Fraction(1, 2))
    audio_format = f'aformat=sample_fmts=fltp:sample_rates={AUDIO_RATE}:channel_layouts=stereo'
    # fps start_time=0 fills a late first frame from t=0; tpad clones the last
    # frame so there are always at least `frames` frames for -frames:v to cut.
    video = (f'[0:v:0]fps=fps={rate_num}/{rate_den}:start_time=0,scale={width}:{height},setsar=1,'
             f'format=yuv420p,tpad=stop_mode=clone:stop={frames}[v]')
    if facts.has_audio:
        inputs = ['-i', str(source_path)]
        audio = (f'[0:a:0]aresample={AUDIO_RATE}:async=1:first_pts=0,{audio_format},'
                 f'apad=whole_len={samples},atrim=end_sample={samples}[a]')
    else:
        inputs = ['-i', str(source_path), '-f', 'lavfi', '-i', f'anullsrc=r={AUDIO_RATE}:cl=stereo']
        audio = f'[1:a]{audio_format},atrim=end_sample={samples}[a]'
    tmp = out_path.with_name(f'.{out_path.stem}.{uuid.uuid4().hex}.partial')
    try:
        _run([*inputs, '-filter_complex', f'{video};{audio}', '-map', '[v]', '-map', '[a]',
              '-frames:v', str(frames),
              '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-profile:v', 'high', '-pix_fmt', 'yuv420p',
              # Fixed, closed GOP; no scene-cut keyframes; no B-frames, so
              # decode order equals display order and the MP4 needs no
              # composition offsets that would complicate concatenation.
              '-g', str(gop), '-keyint_min', str(gop), '-sc_threshold', '0', '-bf', '0',
              '-c:a', 'aac', '-b:a', '128k', '-ar', str(AUDIO_RATE), '-ac', '2',
              '-map_metadata', '-1', '-map_chapters', '-1', '-movflags', '+faststart',
              '-f', 'mp4', str(tmp)], PROXY_TIMEOUT_S)
        os.replace(tmp, out_path)
    finally:
        tmp.unlink(missing_ok=True)
    return {'frames': frames, 'rate': {'num': rate_num, 'den': rate_den}, 'width': width, 'height': height,
            'gop': gop, 'source': asdict(facts)}


def build_filmstrip(source_path, out_path, tiles, tile_height=FILMSTRIP_TILE_HEIGHT, facts=None):
    """One JPEG row of ``tiles`` frames sampled evenly across the duration.

    Returns {'tiles', 'tile_width', 'tile_height'}; the image is
    tiles x tile_width wide and tile_height high.
    """
    facts = facts or source_facts(source_path)
    out_path = Path(out_path)
    tile_width = filmstrip_tile_width(facts.width, facts.height, tile_height)
    # fps at tiles/duration yields one frame per tile interval; tpad guarantees
    # the row is full even when rounding leaves it one frame short.
    sample_rate = Fraction(tiles) / Fraction(facts.duration).limit_denominator(1000000)
    sample_rate = sample_rate.limit_denominator(1000000)
    graph = (f'fps=fps={sample_rate.numerator}/{sample_rate.denominator}:start_time=0,'
             f'scale={tile_width}:{tile_height},setsar=1,tpad=stop_mode=clone:stop={tiles},tile={tiles}x1')
    tmp = out_path.with_name(f'.{out_path.stem}.{uuid.uuid4().hex}.partial')
    try:
        _run(['-i', str(source_path), '-an', '-sn', '-vf', graph, '-frames:v', '1', '-q:v', '4',
              '-f', 'image2', '-c:v', 'mjpeg', str(tmp)], FILMSTRIP_TIMEOUT_S)
        os.replace(tmp, out_path)
    finally:
        tmp.unlink(missing_ok=True)
    return {'tiles': tiles, 'tile_width': tile_width, 'tile_height': tile_height}


# ---- cache -----------------------------------------------------------------

def parse_rate(text):
    """'24' or '30000/1001' -> reduced (num, den) between 1 and 120 fps, else HTTP 422."""
    match = _RATE_RE.match(text or '')
    if not match or int(match.group(1)) == 0 or int(match.group(2) or 1) == 0:
        raise HTTPException(422, 'Frame rate must be a positive whole number or fraction, such as 24 or 30000/1001')
    rate = Fraction(int(match.group(1)), int(match.group(2) or 1))
    if not MIN_RATE <= rate <= MAX_RATE:
        raise HTTPException(422, f'Frame rate must be between {MIN_RATE} and {MAX_RATE} fps')
    return rate.numerator, rate.denominator


def _rate_text(num, den):
    return str(num) if den == 1 else f'{num}/{den}'


def _source_key(path):
    st = os.stat(path)
    return (st.st_size, st.st_mtime_ns)


def _video_source(project, item_id):
    """The owning item's source file path; 404 for another film, 409 if not a finished video."""
    session(project)
    item = get(project, item_id)
    if item.get('kind') != 'video':
        raise HTTPException(409, 'Only video clips have editing proxies')
    if item.get('status') != 'complete' or not item.get('path') or not Path(item['path']).is_file():
        raise HTTPException(409, 'This video is not finished yet')
    if not _ID_RE.match(item['id']):
        raise HTTPException(409, 'This video cannot be prepared for editing')
    return item['id'], Path(item['path'])


def _paths(project, item_id, num, den, short_edge=SHORT_EDGE):
    stem = f'{item_id}.{num}-{den}.{short_edge}'
    base = folder(project) / 'proxies'
    return stem, base / f'{stem}.mp4', base / f'{stem}.json'


def _read_sidecar(path):
    try:
        return json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return None


def _write_sidecar(path, data):
    tmp = path.with_name(f'.{path.name}.{uuid.uuid4().hex}.partial')
    tmp.write_text(json.dumps(data))
    os.replace(tmp, path)


def _proxy_key(source, num, den, short_edge):
    size, mtime_ns = _source_key(source)
    return {'size': size, 'mtime_ns': mtime_ns, 'rate': [num, den], 'short_edge': short_edge, 'version': PROXY_VERSION}


def _ready(source, video, sidecar, num, den, short_edge):
    """The sidecar if the cached proxy matches the current source and settings, else None."""
    meta = _read_sidecar(sidecar)
    if meta and video.is_file() and meta.get('key') == _proxy_key(source, num, den, short_edge):
        return meta
    return None


def _state_locked(stem, source, video, sidecar, num, den, short_edge):
    meta = _ready(source, video, sidecar, num, den, short_edge)
    if meta:
        return 'ready', meta
    if stem in _building:
        return 'building', None
    failure = _failed.get(stem)
    if failure and failure[0] == _safe_source_key(source):
        return 'failed', failure[1]
    return 'missing', None


def proxy_state(project, item_id, source, num, den, short_edge=SHORT_EDGE):
    """('ready', meta) | ('building', None) | ('failed', message) | ('missing', None)."""
    stem, video, sidecar = _paths(project, item_id, num, den, short_edge)
    with _lock:
        return _state_locked(stem, source, video, sidecar, num, den, short_edge)


def ensure_proxy(project, item_id, source, num, den, short_edge=SHORT_EDGE, retry=False):
    """Start a build if the proxy is missing (or failed and ``retry`` is set).

    Returns the state after the call, as ``proxy_state`` does. The check and
    the reservation happen under one lock, so simultaneous requests for the
    same proxy start exactly one build.
    """
    stem, video, sidecar = _paths(project, item_id, num, den, short_edge)
    with _lock:
        state = _state_locked(stem, source, video, sidecar, num, den, short_edge)
        if state[0] in ('ready', 'building') or (state[0] == 'failed' and not retry):
            return state
        _failed.pop(stem, None)
        _building.add(stem)
    _spawn(_work, project, item_id, str(source), num, den, short_edge)
    return 'building', None


def _spawn(target, *args):
    threading.Thread(target=target, args=args, daemon=True).start()


def _work(project, item_id, source, num, den, short_edge):
    stem, video, sidecar = _paths(project, item_id, num, den, short_edge)
    # Taken before measuring: a source replaced mid-build leaves a sidecar
    # (or a failure record) that no longer matches, so it is rebuilt next time.
    started = _safe_source_key(source)
    try:
        key = _proxy_key(source, num, den, short_edge)
        video.parent.mkdir(parents=True, exist_ok=True)
        meta = build_proxy(source, video, num, den, short_edge)
        _write_sidecar(sidecar, {**meta, 'key': key})
    except Exception as exc:
        if stopping():
            return  # nothing to record: a proxy is rebuilt when it is next asked for
        if isinstance(exc, ValueError):
            message = str(exc)
        else:
            log.exception('proxy build failed for %s', stem)
            message = 'Preparing this clip for editing failed.'
        with _lock:
            _failed[stem] = (started, message)
    finally:
        with _lock:
            _building.discard(stem)


def _safe_source_key(source):
    try:
        return _source_key(source)
    except OSError:
        return None


def filmstrip(project, item_id, source, tile_height=FILMSTRIP_TILE_HEIGHT):
    """(jpeg path, layout) for the item, rebuilt when the source changed."""
    base = folder(project) / 'proxies'
    image, sidecar = base / f'{item_id}.filmstrip.{tile_height}.jpg', base / f'{item_id}.filmstrip.{tile_height}.json'
    size, mtime_ns = _source_key(source)
    key = {'size': size, 'mtime_ns': mtime_ns, 'tile_height': tile_height, 'version': PROXY_VERSION}
    meta = _read_sidecar(sidecar)
    if meta and image.is_file() and meta.get('key') == key:
        return image, meta
    base.mkdir(parents=True, exist_ok=True)
    facts = source_facts(source)
    layout = build_filmstrip(source, image, filmstrip_tiles(facts.duration), tile_height, facts=facts)
    meta = {**layout, 'key': key}
    _write_sidecar(sidecar, meta)
    return image, meta


# ---- routes ----------------------------------------------------------------

@router.get('/api/projects/{project}/film-media/{item_id}/proxy')
def proxy(project: str, item_id: str, rate: str, retry: bool = False):
    num, den = parse_rate(rate)
    item_id, source = _video_source(project, item_id)
    state, detail = ensure_proxy(project, item_id, source, num, den, retry=retry)
    if state == 'ready':
        return FileResponse(_paths(project, item_id, num, den)[1], media_type='video/mp4')
    if state == 'failed':
        raise HTTPException(409, f'{detail} Request again with retry=true to try once more.')
    return JSONResponse({'status': 'building'}, status_code=202)


@router.get('/api/projects/{project}/film-media/{item_id}/proxy-info')
def proxy_info(project: str, item_id: str, rate: str):
    num, den = parse_rate(rate)
    item_id, source = _video_source(project, item_id)
    state, detail = proxy_state(project, item_id, source, num, den)
    if state == 'failed':
        return {'status': 'failed', 'error': detail}
    if state != 'ready':
        return {'status': state}
    src = detail['source']
    base = f'/api/projects/{project}/film-media/{item_id}'
    return {'status': 'ready', 'frames': detail['frames'], 'rate': {'num': num, 'den': den},
            'width': detail['width'], 'height': detail['height'], 'has_source_audio': src['has_audio'],
            'proxy_url': f'{base}/proxy?rate={_rate_text(num, den)}', 'filmstrip_url': f'{base}/filmstrip',
            'filmstrip_tiles': filmstrip_tiles(src['duration']),
            'filmstrip_tile_width': filmstrip_tile_width(src['width'], src['height']),
            'filmstrip_tile_height': FILMSTRIP_TILE_HEIGHT}


@router.get('/api/projects/{project}/film-media/{item_id}/filmstrip')
def filmstrip_image(project: str, item_id: str):
    item_id, source = _video_source(project, item_id)
    try:
        image, _ = filmstrip(project, item_id, source)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    return FileResponse(image, media_type='image/jpeg')
