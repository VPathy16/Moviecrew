import importlib
import json
import os
import shutil
import subprocess
import threading
import uuid
from pathlib import Path

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from moviecrew import projects
from moviecrew.crew import MovieCrew
from moviecrew.mock import MockLLMClient
from moviecrew.image import MockImageProvider
from moviecrew.studio import StudioSession, Stage
from moviecrew.render import FakeRenderClient
from moviecrew.portal import film_workflow as flow
from moviecrew.portal import proxy

portal = importlib.import_module('moviecrew.portal.app')

pytestmark = pytest.mark.skipif(not shutil.which('ffmpeg') or not shutil.which('ffprobe'), reason='ffmpeg required')


def ffmpeg(*args):
    subprocess.run(['ffmpeg', '-nostdin', '-loglevel', 'error', '-y', *args], check=True)


def ffprobe(path, *args):
    result = subprocess.run(['ffprobe', '-v', 'error', *args, '-of', 'json', str(path)], capture_output=True, text=True, check=True)
    return json.loads(result.stdout)


def streams(path):
    return {s['codec_type']: s for s in ffprobe(path, '-count_frames', '-show_streams')['streams']}


def video_packets(path):
    return ffprobe(path, '-select_streams', 'v:0', '-show_entries', 'packet=pts,duration,flags')['packets']


H264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p']


@pytest.fixture(scope='module')
def src(tmp_path_factory):
    d = tmp_path_factory.mktemp('sources')
    # 30 fps, 90 frames; frame n has luma 16+2n so every frame is identifiable.
    # Mono 44.1 kHz audio, to check the proxy converts it to 48 kHz stereo.
    ffmpeg('-f', 'lavfi', '-i', 'color=c=black:s=64x36:r=30:d=3,format=yuv420p,geq=lum=16+2*N:cb=128:cr=128',
           '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=3', *H264, '-c:a', 'aac', '-ac', '1', d/'counter30.mp4')
    # 25 fps, no audio, Matroska (which stores no frame count at all).
    ffmpeg('-f', 'lavfi', '-i', 'testsrc=size=64x36:rate=25:duration=2', *H264, d/'silent25.mkv')
    # 29.97 fps, 60 frames = 2.002 s.
    ffmpeg('-f', 'lavfi', '-i', 'testsrc=size=64x36:rate=30000/1001', '-frames:v', '60', *H264, d/'ntsc.mp4')
    # Variable frame rate: the first 30 frames at 30 fps, then every third one.
    ffmpeg('-f', 'lavfi', '-i', 'testsrc=size=64x36:rate=30:duration=2', '-vf', "select='lt(n,30)+not(mod(n,3))'",
           '-fps_mode', 'vfr', *H264, d/'vfr.mp4')
    ffmpeg('-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=24:duration=1', *H264, d/'tiny.mp4')
    ffmpeg('-f', 'lavfi', '-i', 'testsrc=size=720x1280:rate=24:duration=0.5', *H264, d/'portrait.mp4')
    # Odd dimensions, smaller than 540.
    ffmpeg('-f', 'lavfi', '-i', 'testsrc=size=201x113:rate=24:duration=0.5', '-c:v', 'libx264', '-preset', 'ultrafast',
           '-pix_fmt', 'yuv444p', d/'odd.mp4')
    return d


# ---- source facts ------------------------------------------------------------

def test_source_facts_frame_count_rate_and_audio(src):
    facts = proxy.source_facts(src/'counter30.mp4')
    assert (facts.frames, facts.rate_num, facts.rate_den, facts.has_audio) == (90, 30, 1, True)
    assert facts.duration == pytest.approx(3.0) and (facts.width, facts.height) == (64, 36)
    # Matroska has no nb_frames field; the count comes from the packets read.
    assert 'nb_frames' not in ffprobe(src/'silent25.mkv', '-show_streams')['streams'][0]
    facts = proxy.source_facts(src/'silent25.mkv')
    assert (facts.frames, facts.rate_num, facts.rate_den, facts.has_audio) == (50, 25, 1, False)
    facts = proxy.source_facts(src/'ntsc.mp4')
    assert (facts.frames, facts.rate_num, facts.rate_den) == (60, 30000, 1001)
    assert facts.duration == pytest.approx(2.002)


def test_source_facts_vfr_and_unreadable(src, tmp_path):
    facts = proxy.source_facts(src/'vfr.mp4')
    assert facts.frames == len(video_packets(src/'vfr.mp4')) == 40
    assert facts.rate_num > 0 and facts.rate_den > 0 and facts.duration > 1.8
    junk = tmp_path/'junk.mp4'
    junk.write_bytes(b'not a video')
    with pytest.raises(ValueError):
        proxy.source_facts(junk)
    with pytest.raises(ValueError):
        proxy.source_facts(tmp_path/'missing.mp4')


# ---- pure helpers ------------------------------------------------------------

def test_frame_count_rounds_half_up():
    assert proxy.proxy_frame_count(3.0, 24, 1) == 72
    assert proxy.proxy_frame_count(3.0, 30000, 1001) == 90       # 89.91
    assert proxy.proxy_frame_count(2.002, 24, 1) == 48           # 48.048
    assert proxy.proxy_frame_count(1.53125, 16, 1) == 25         # exactly 24.5 (binary-exact duration)
    assert proxy.proxy_frame_count(1.46875, 16, 1) == 24         # exactly 23.5
    assert proxy.proxy_frame_count(0.001, 24, 1) == 1


def test_dimensions_gop_tiles_and_rate_parsing():
    assert proxy.proxy_dimensions(1920, 1080) == (960, 540)
    assert proxy.proxy_dimensions(1080, 1920) == (540, 960)
    assert proxy.proxy_dimensions(160, 90) == (160, 90)
    assert proxy.proxy_dimensions(201, 113) == (200, 112)
    assert proxy.gop_frames(24, 1) == 12 and proxy.gop_frames(30000, 1001) == 15 and proxy.gop_frames(1, 1) == 1
    assert [proxy.filmstrip_tiles(d) for d in (0.2, 0.5, 2.4, 2.5, 59.9, 600)] == [1, 1, 2, 3, 60, 60]
    assert proxy.parse_rate('24') == (24, 1)
    assert proxy.parse_rate('30000/1001') == (30000, 1001)
    assert proxy.parse_rate('48/2') == (24, 1)
    for bad in ('', '0', '121', '24.0', '-24', '1/0', '24/', '24 ', 'abc', '24;x', '1000000', '1/2000'):
        with pytest.raises(HTTPException) as exc:
            proxy.parse_rate(bad)
        assert exc.value.status_code == 422


# ---- proxy output ------------------------------------------------------------

@pytest.mark.parametrize('name,rate,frames', [
    ('counter30.mp4', (24, 1), 72), ('counter30.mp4', (30000, 1001), 90),
    ('silent25.mkv', (24, 1), 48), ('silent25.mkv', (30000, 1001), 60),
    ('ntsc.mp4', (24, 1), 48), ('vfr.mp4', (24, 1), None),
])
def test_proxy_is_constant_rate_with_exact_frames_and_audio(src, tmp_path, name, rate, frames):
    out = tmp_path/'p.mp4'
    meta = proxy.build_proxy(src/name, out, *rate)
    if frames is None:
        frames = proxy.proxy_frame_count(proxy.source_facts(src/name).duration, *rate)
    assert meta['frames'] == frames
    info = streams(out)
    v, a = info['video'], info['audio']
    assert int(v['nb_read_frames']) == frames
    assert v['avg_frame_rate'] == v['r_frame_rate'] == f'{rate[0]}/{rate[1]}'
    assert (v['codec_name'], v['pix_fmt']) == ('h264', 'yuv420p')
    packets = video_packets(out)
    assert len({p['duration'] for p in packets}) == 1                       # constant frame duration
    pts = [int(p['pts']) for p in packets]
    assert pts == sorted(pts) and pts[0] == 0                                # no B-frames, starts at 0
    gop = proxy.gop_frames(*rate)
    assert [i for i, p in enumerate(packets) if 'K' in p['flags']] == list(range(0, frames, gop))
    assert (a['codec_name'], a['sample_rate'], a['channels']) == ('aac', '48000', 2)
    assert float(a['duration']) == pytest.approx(frames * rate[1] / rate[0], abs=0.03)
    assert not list(tmp_path.glob('.*partial'))


def test_proxy_frames_map_to_the_right_source_frames(src, tmp_path):
    out = tmp_path/'p.mp4'
    proxy.build_proxy(src/'counter30.mp4', out, 24, 1)
    raw = subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', str(out), '-vf', 'scale=1:1,format=gray', '-f', 'rawvideo', '-'],
                         capture_output=True, check=True).stdout
    assert len(raw) == 72
    for k, luma in enumerate(raw):
        # Proxy frame k shows the source at k/24 s, i.e. source frame ~k*30/24.
        # Gray output expands limited-range luma 16+2n to full range 2n*255/219.
        source_frame = luma * 219 / 255 / 2
        assert abs(source_frame - k * 30 / 24) <= 1, (k, source_frame)


@pytest.mark.parametrize('name,expected', [
    ('tiny.mp4', (160, 90)), ('portrait.mp4', (540, 960)), ('odd.mp4', (200, 112)),
])
def test_proxy_dimensions_are_even_capped_and_keep_aspect(src, tmp_path, name, expected):
    out = tmp_path/'p.mp4'
    proxy.build_proxy(src/name, out, 24, 1)
    v = streams(out)['video']
    w, h = v['width'], v['height']
    source = streams(src/name)['video']
    sw, sh = source['width'], source['height']
    assert (w, h) == expected and v['pix_fmt'] == 'yuv420p'
    assert w % 2 == 0 and h % 2 == 0 and min(w, h) <= 540
    assert w <= sw and h <= sh
    assert abs(w - h * sw / sh) <= 1


def test_concatenated_proxies_have_the_summed_frame_count(src, tmp_path):
    a, b = tmp_path/'a.mp4', tmp_path/'b.mp4'
    fa = proxy.build_proxy(src/'counter30.mp4', a, 24, 1)['frames']
    fb = proxy.build_proxy(src/'silent25.mkv', b, 24, 1)['frames']
    listing = tmp_path/'list.txt'
    listing.write_text(f"file '{a}'\nfile '{b}'\nfile '{a}'\n")
    joined = tmp_path/'joined.mp4'
    ffmpeg('-f', 'concat', '-safe', '0', '-i', str(listing), '-c', 'copy', str(joined))
    info = streams(joined)
    assert int(info['video']['nb_read_frames']) == 2 * fa + fb == 192
    assert float(info['audio']['duration']) == pytest.approx(192 / 24, abs=0.05)


def test_filmstrip_is_one_row_of_tiles(src, tmp_path):
    out = tmp_path/'strip.jpg'
    layout = proxy.build_filmstrip(src/'counter30.mp4', out, 3)
    assert layout == {'tiles': 3, 'tile_width': 160, 'tile_height': 90}
    v = streams(out)['video']
    assert (v['width'], v['height']) == (3 * 160, 90)
    layout = proxy.build_filmstrip(src/'portrait.mp4', out, 1)
    v = streams(out)['video']
    assert (v['width'], v['height']) == (layout['tile_width'], 90) == (50, 90)


# ---- routes ------------------------------------------------------------------

@pytest.fixture
def setup(tmp_path, monkeypatch):
    monkeypatch.setenv('MOVIECREW_PROJECTS_ROOT', str(tmp_path / 'db'))
    fake = FakeRenderClient()
    monkeypatch.setattr(portal, '_render_client', lambda: (fake, None))
    for name in ('film-a', 'film-b'):
        s = StudioSession(name, Stage.SHOT_DEFS, MovieCrew(MockLLMClient()).make('A keeper.'), str(tmp_path/name), MockImageProvider(), backend='mock')
        s.produce()
        projects.save(s)
        portal._sessions[name] = s
    flow.init()
    proxy._building.clear()
    proxy._failed.clear()
    # Builds run inline so a request's 202 is followed by a ready proxy.
    monkeypatch.setattr(proxy, '_spawn', lambda target, *args: target(*args))
    yield TestClient(portal.app), tmp_path
    proxy._building.clear()
    proxy._failed.clear()
    portal._sessions.pop('film-a', None)
    portal._sessions.pop('film-b', None)


def add_video(tmp_path, source, **extra):
    path = tmp_path/f'{uuid.uuid4()}.mp4'
    shutil.copy(source, path)
    item = {'id': str(uuid.uuid4()), 'project': 'film-a', 'kind': 'video', 'status': 'complete', 'path': str(path), **extra}
    flow.put(item)
    return item


def count_runs(monkeypatch):
    calls = []
    real = proxy._run

    def counted(args, timeout):
        calls.append(args)
        return real(args, timeout)
    monkeypatch.setattr(proxy, '_run', counted)
    return calls


def test_proxy_route_builds_then_serves_with_ranges(setup, src, monkeypatch):
    client, tmp = setup
    item = add_video(tmp, src/'counter30.mp4')
    base = f"/api/projects/film-a/film-media/{item['id']}"
    assert client.get(base+'/proxy-info?rate=24').json() == {'status': 'missing'}
    first = client.get(base+'/proxy?rate=24')
    assert first.status_code == 202 and first.json() == {'status': 'building'}
    ready = client.get(base+'/proxy?rate=24')
    assert ready.status_code == 200 and ready.headers['content-type'] == 'video/mp4'
    part = client.get(base+'/proxy?rate=24', headers={'Range': 'bytes=0-99'})
    assert part.status_code == 206 and len(part.content) == 100
    info = client.get(base+'/proxy-info?rate=24').json()
    assert info == {'status': 'ready', 'frames': 72, 'rate': {'num': 24, 'den': 1}, 'width': 64, 'height': 36,
                    'has_source_audio': True, 'proxy_url': base+'/proxy?rate=24', 'filmstrip_url': base+'/filmstrip',
                    'filmstrip_tiles': 3, 'filmstrip_tile_width': 160, 'filmstrip_tile_height': 90}
    strip = client.get(info['filmstrip_url'])
    assert strip.status_code == 200 and strip.headers['content-type'] == 'image/jpeg'
    # A rational rate is its own proxy, and its URL round-trips.
    assert client.get(base+'/proxy?rate=30000/1001').status_code == 202
    ntsc = client.get(base+'/proxy-info?rate=30000/1001').json()
    assert ntsc['frames'] == 90 and ntsc['proxy_url'] == base+'/proxy?rate=30000/1001'
    assert client.get(ntsc['proxy_url']).status_code == 200
    assert not list((tmp/'film-a'/'film_media'/'proxies').glob('.*'))  # no partial files left


def test_routes_check_ownership_rate_and_kind(setup, src):
    client, tmp = setup
    item = add_video(tmp, src/'counter30.mp4')
    for route in ('/proxy?rate=24', '/proxy-info?rate=24', '/filmstrip'):
        assert client.get(f"/api/projects/film-b/film-media/{item['id']}{route}").status_code == 404
        assert client.get(f"/api/projects/film-a/film-media/{uuid.uuid4()}{route}").status_code == 404
    for bad in ('0', '121', 'abc', '24.5', '..%2F..', '24%20', '1/0'):
        response = client.get(f"/api/projects/film-a/film-media/{item['id']}/proxy?rate={bad}")
        assert response.status_code == 422, bad
        assert 'Frame rate' in response.json()['detail']
    assert client.get(f"/api/projects/film-a/film-media/{item['id']}/proxy").status_code == 422
    export = add_video(tmp, src/'counter30.mp4', kind='export')
    queued = add_video(tmp, src/'counter30.mp4', status='queued')
    for other in (export, queued):
        for route in ('/proxy?rate=24', '/proxy-info?rate=24', '/filmstrip'):
            response = client.get(f"/api/projects/film-a/film-media/{other['id']}{route}")
            assert response.status_code == 409 and response.json()['detail']


def test_cache_hit_does_not_rebuild_and_source_change_does(setup, src, monkeypatch):
    client, tmp = setup
    item = add_video(tmp, src/'counter30.mp4')
    base = f"/api/projects/film-a/film-media/{item['id']}"
    calls = count_runs(monkeypatch)
    assert client.get(base+'/proxy?rate=24').status_code == 202
    assert client.get(base+'/filmstrip').status_code == 200
    assert len(calls) == 2
    for _ in range(3):
        assert client.get(base+'/proxy?rate=24').status_code == 200
        assert client.get(base+'/filmstrip').status_code == 200
        assert client.get(base+'/proxy-info?rate=24').json()['status'] == 'ready'
    assert len(calls) == 2
    # Replace the source with a different, shorter clip.
    shutil.copy(src/'silent25.mkv', item['path'])
    os.utime(item['path'], ns=(1, 1))
    assert client.get(base+'/proxy-info?rate=24').json() == {'status': 'missing'}
    assert client.get(base+'/proxy?rate=24').status_code == 202
    info = client.get(base+'/proxy-info?rate=24').json()
    assert info['frames'] == 48 and info['has_source_audio'] is False
    assert client.get(base+'/filmstrip').status_code == 200
    assert len(calls) == 4


def test_failed_build_is_reported_and_retryable(setup, src, monkeypatch):
    client, tmp = setup
    item = add_video(tmp, src/'counter30.mp4')
    base = f"/api/projects/film-a/film-media/{item['id']}"
    real = proxy.build_proxy

    def broken(*args, **kwargs):
        raise ValueError('Preparing this clip for editing failed.')
    monkeypatch.setattr(proxy, 'build_proxy', broken)
    assert client.get(base+'/proxy?rate=24').status_code == 202
    assert client.get(base+'/proxy-info?rate=24').json() == {'status': 'failed', 'error': 'Preparing this clip for editing failed.'}
    failed = client.get(base+'/proxy?rate=24')
    assert failed.status_code == 409 and 'retry=true' in failed.json()['detail']
    # Polling does not silently start another build.
    attempts = []
    monkeypatch.setattr(proxy, 'build_proxy', lambda *a, **k: attempts.append(a) or real(*a, **k))
    assert client.get(base+'/proxy?rate=24').status_code == 409 and not attempts
    assert client.get(base+'/proxy?rate=24&retry=true').status_code == 202
    assert len(attempts) == 1
    assert client.get(base+'/proxy?rate=24').status_code == 200


def test_a_crash_is_recorded_as_a_failure(setup, src, monkeypatch):
    client, tmp = setup
    item = add_video(tmp, src/'counter30.mp4')
    monkeypatch.setattr(proxy, 'build_proxy', lambda *a, **k: 1 / 0)
    base = f"/api/projects/film-a/film-media/{item['id']}"
    assert client.get(base+'/proxy?rate=24').status_code == 202
    assert client.get(base+'/proxy-info?rate=24').json()['status'] == 'failed'
    assert not proxy._building


def test_concurrent_requests_start_one_build(setup, src, monkeypatch):
    _, tmp = setup
    item = add_video(tmp, src/'counter30.mp4')
    spawned = []
    monkeypatch.setattr(proxy, '_spawn', lambda target, *args: spawned.append(args))
    barrier = threading.Barrier(8)
    states = []

    def request():
        barrier.wait()
        states.append(proxy.ensure_proxy('film-a', item['id'], Path(item['path']), 24, 1)[0])
    threads = [threading.Thread(target=request) for _ in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert states == ['building'] * 8 and len(spawned) == 1
    assert proxy.proxy_state('film-a', item['id'], Path(item['path']), 24, 1) == ('building', None)
    # A different rate is a different proxy.
    proxy.ensure_proxy('film-a', item['id'], Path(item['path']), 25, 1)
    assert len(spawned) == 2
