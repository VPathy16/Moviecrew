"""Sound items and the audio lanes of the export, measured with real ffmpeg.

Sources are synthetic: sine tones at a known amplitude, a different
frequency per source, silence elsewhere. The export is decoded and measured
in windows, either as a single-frequency amplitude (so overlapping tones can
be told apart) or by where a tone first crosses half its amplitude.

Tolerances, and why:
* Position: AAC can smear an onset (pre-echo from its transform blocks). A
  tone counts as "at its start" when its first sample above half amplitude
  lies within ONSET_TOLERANCE samples of where a phase-0 sine starting at the
  expected sample would first exceed half amplitude. Measured deviation with
  ffmpeg's aac encoder at 192 kb/s is 0 samples, so 8 samples (1/6 ms) is
  margin, not slack: a one-frame error is 1600-2000 samples. "Silent before"
  means the RMS from 40 ms to 2 ms before the start is under 1 % of the
  tone's amplitude (measured: under 0.1 %).
* Level: the encode reproduces a steady tone's amplitude to within 0.1 %
  (measured); levels and ratios are asserted to LEVEL_TOLERANCE, 2 %.
"""
import importlib
import json
import math
import shutil
import subprocess
import uuid
from array import array

import pytest
from fastapi.testclient import TestClient
from moviecrew import projects
from moviecrew.crew import MovieCrew
from moviecrew.mock import MockLLMClient
from moviecrew.image import MockImageProvider
from moviecrew.studio import StudioSession, Stage
from moviecrew.render import FakeRenderClient
from moviecrew.sequence import FrameRate, Sequence, duration
from moviecrew.portal import film_workflow as flow
from moviecrew.portal import sequences

portal = importlib.import_module('moviecrew.portal.app')

pytestmark = pytest.mark.skipif(not shutil.which('ffmpeg') or not shutil.which('ffprobe'), reason='ffmpeg required')

RATE = 48000
FRAME = 2000  # samples per frame at 24 fps
ONSET_TOLERANCE = 8  # samples, 1/6 ms
GAP = 96  # samples, 2 ms: how far from an edge "silent" and "full level" are measured
LEVEL_TOLERANCE = 0.02
SILENT = 0.01  # relative to the tone's amplitude


@pytest.fixture
def setup(tmp_path, monkeypatch):
    monkeypatch.setenv('MOVIECREW_PROJECTS_ROOT', str(tmp_path / 'db'))
    fake = FakeRenderClient()
    monkeypatch.setattr(portal, '_render_client', lambda: (fake, None))
    monkeypatch.setattr(flow, 'launch', lambda *args: None)
    for name in ('film-a', 'film-b'):
        s = StudioSession(name, Stage.SHOT_DEFS, MovieCrew(MockLLMClient()).make('A keeper.'), str(tmp_path/name), MockImageProvider(), backend='mock')
        s.produce()
        projects.save(s)
        portal._sessions[name] = s
    flow.init()
    yield TestClient(portal.app)
    portal._sessions.pop('film-a', None)
    portal._sessions.pop('film-b', None)


# ---- sources -------------------------------------------------------------------

def ffmpeg(*args):
    subprocess.run(['ffmpeg', '-nostdin', '-loglevel', 'error', '-y', *args], check=True)


def tone(amplitude, frequency, start=0.0, end=None):
    """An aevalsrc expression: a phase-0 sine from `start` to `end` seconds, silence elsewhere."""
    window = f'gte(t,{start})' + (f'*lt(t,{end})' if end is not None else '')
    return f'{window}*{amplitude}*sin(2*PI*{frequency}*(t-{start}))'


def sound(path, *parts, seconds=2.0, channels=2):
    """A float WAV whose every channel is the sum of the `tone(...)` expressions."""
    expression = '+'.join(parts)
    ffmpeg('-f', 'lavfi', '-i', f"aevalsrc='{'|'.join([expression] * channels)}':s={RATE}:d={seconds}",
           '-c:a', 'pcm_f32le', str(path))
    return path


def picture(path, frames, *parts):
    """A 64x64 24 fps video, with an AAC stereo soundtrack of `parts` if any are given."""
    args = ['-f', 'lavfi', '-i', 'color=c=gray:s=64x64:r=24']
    if parts:
        expression = '+'.join(parts)
        args += ['-f', 'lavfi', '-i', f"aevalsrc='{expression}|{expression}':s={RATE}:d={frames / 24}",
                 '-c:a', 'aac', '-b:a', '192k']
    ffmpeg(*args, '-frames:v', str(frames), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', str(path))
    return path


@pytest.fixture(scope='module')
def media(tmp_path_factory):
    d = tmp_path_factory.mktemp('audio-lane-sources')
    return {
        'silent48': picture(d/'silent48.mp4', 48),
        'toned48': picture(d/'toned48.mp4', 48, tone(0.2, 480)),
        'a960': sound(d/'a960.wav', tone(0.5, 960)),
        'b1200': sound(d/'b1200.wav', tone(0.5, 1200)),
        # 480 Hz for the first second, 1200 Hz for the second.
        'changes': sound(d/'changes.wav', tone(0.5, 480, 0, 1), tone(0.5, 1200, 1)),
        'quiet960': sound(d/'quiet960.wav', tone(0.2, 960)),
        'mono1200': sound(d/'mono1200.wav', tone(0.2, 1200), channels=1),
        'full960': sound(d/'full960.wav', tone(1.0, 960)),
        'loud960': sound(d/'loud960.wav', tone(0.4, 960)),
        'loud1200': sound(d/'loud1200.wav', tone(0.4, 1200)),
        'long960': sound(d/'long960.wav', tone(0.5, 960), seconds=3.0),
    }


def add_picture(path, frames, has_audio, project='film-a'):
    item = {'id': str(uuid.uuid4()), 'project': project, 'kind': 'video', 'status': 'complete',
            'duration_s': frames / 24, 'width': 64, 'height': 64, 'path': str(path), 'has_audio': has_audio}
    flow.put(item)
    return item['id']


def upload(client, path, name='Sound', project='film-a'):
    response = client.post(f'/api/projects/{project}/audio', params={'name': name}, content=path.read_bytes())
    assert response.status_code == 200, response.text
    return response.json()


# ---- edits ---------------------------------------------------------------------

def post(client, base, commands, project='film-a'):
    return client.post(f'/api/projects/{project}/sequence/commands', json={'base_revision': base, 'commands': commands})


def insert(index, clip_id, media_id, source_in, source_out):
    return {'op': 'insert_clip', 'index': index,
            'clip': {'id': clip_id, 'takes': [{'media_id': media_id, 'source_in': source_in, 'source_out': source_out}],
                     'active': 0, 'mute': False, 'gain_db': 0.0}}


def add_lane(lane_id, kind='music'):
    return {'op': 'add_lane', 'lane': {'id': lane_id, 'kind': kind, 'name': lane_id.title(), 'clips': []}}


def add_lane_clip(lane_id, clip_id, media_id, source_in, source_out, offset=0, anchor_id=None, **extra):
    clip = {'id': clip_id, 'media_id': media_id, 'source_in': source_in, 'source_out': source_out,
            'anchor_id': anchor_id, 'offset': offset, 'gain_db': 0.0, 'fade_in': 0, 'fade_out': 0, 'mute': False, **extra}
    return {'op': 'add_lane_clip', 'lane_id': lane_id, 'clip': clip}


def build(client, commands, base=0):
    response = post(client, base, commands)
    assert response.status_code == 200, response.text
    return Sequence.from_dict(response.json()['sequence'])


def export(client):
    response = client.post('/api/projects/film-a/exports')
    assert response.status_code == 200, response.text
    flow.work('film-a', response.json()['id'])
    item = flow.get('film-a', response.json()['id'])
    assert item['status'] == 'complete', item.get('error')
    return item['path']


# ---- measurement ---------------------------------------------------------------

def decode(path):
    """(left, right) channels of the export's sound, 48 kHz float."""
    raw = subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', str(path), '-vn', '-ac', '2', '-ar', str(RATE),
                          '-f', 'f32le', '-'], capture_output=True, check=True).stdout
    samples = array('f', raw)
    return samples[0::2], samples[1::2]


def level(samples, start, end, frequency):
    """Amplitude of the `frequency` component over [start, end): single-frequency correlation.

    Windows here hold a whole number of cycles of every test frequency, so
    other tones contribute nothing.
    """
    step = 2 * math.pi * frequency / RATE
    s = c = 0.0
    for n in range(start, end):
        s += samples[n] * math.sin(step * n)
        c += samples[n] * math.cos(step * n)
    return 2 * math.hypot(s, c) / (end - start)


def rms(samples, start, end):
    return math.sqrt(sum(x * x for x in samples[start:end]) / (end - start))


def onset(samples, threshold, start=0):
    return next(i for i in range(start, len(samples)) if abs(samples[i]) > threshold)


def half_amplitude_delay(frequency):
    """Samples after its start until a phase-0 sine first exceeds half its amplitude."""
    return math.floor(RATE / (12 * frequency)) + 1


def assert_starts_at(samples, sample, amplitude, frequency):
    """Silent until 2 ms before `sample`, crossing half amplitude where a tone
    starting at `sample` would (to within 1 ms), and at full level from 2 ms
    after it. Returns the measured crossing."""
    assert rms(samples, max(0, sample - 20 * GAP), sample - GAP) < SILENT * amplitude
    found = onset(samples, amplitude / 2, max(0, sample - 20 * GAP))
    assert abs(found - (sample + half_amplitude_delay(frequency))) <= ONSET_TOLERANCE, (found, sample)
    assert level(samples, sample + GAP, sample + GAP + 2 * FRAME, frequency) == pytest.approx(amplitude, rel=LEVEL_TOLERANCE)
    return found


def stream_durations(path):
    out = subprocess.run(['ffprobe', '-v', 'error', '-show_streams', '-of', 'json', str(path)],
                         capture_output=True, text=True, check=True).stdout
    found = {s['codec_type']: float(s['duration']) for s in json.loads(out)['streams']}
    return found['video'], found['audio']


def assert_lengths_match(path, frames, rate=(24, 1)):
    video_s, audio_s = stream_durations(path)
    assert video_s == pytest.approx(frames * rate[1] / rate[0], abs=1e-3)
    assert abs(audio_s - video_s) <= 1024 / RATE


# ---- sound items ---------------------------------------------------------------

def encode(source, path, *codec):
    ffmpeg('-i', str(source), *codec, str(path))
    return path


def test_sound_files_of_every_common_kind_upload_as_sound_items(setup, media, tmp_path):
    client = setup
    formats = [('wav', ['-c:a', 'pcm_s16le'], 'audio/wav'), ('mp3', ['-c:a', 'libmp3lame'], 'audio/mpeg'),
               ('m4a', ['-c:a', 'aac'], 'audio/mp4'), ('aac', ['-c:a', 'aac', '-f', 'adts'], 'audio/aac'),
               ('flac', ['-c:a', 'flac'], 'audio/flac'), ('ogg', ['-c:a', 'libopus'], 'audio/ogg')]
    for extension, codec, media_type in formats:
        # Each file is named for what it is; the item must say the same without being told.
        path = encode(media['a960'], tmp_path/f'tone.{extension}', *codec)
        # The name says mp3 whatever the file is: the type comes from the bytes.
        item = upload(client, path, name='tone.mp3')
        assert (item['kind'], item['status'], item['media_type']) == ('audio', 'complete', media_type), extension
        assert item['duration_s'] == pytest.approx(2.0, abs=0.05) and item['sample_rate'] == RATE
        assert item['channels'] == 2 and item['name'] == 'tone.mp3'
        assert 'path' not in item and 'video_url' not in item
        assert item['audio_url'] == f"/api/projects/film-a/film-media/{item['id']}"
        assert flow.get('film-a', item['id'])['path'].endswith(f"{item['id']}.{extension}")
        played = client.get(item['audio_url'])
        assert played.status_code == 200 and played.headers['content-type'] == media_type
        assert played.content == path.read_bytes()  # served as uploaded


def test_a_sound_item_is_listed_served_with_ranges_and_has_a_waveform(setup, media):
    client = setup
    # A tab and a right-to-left override become spaces; the name is cut to MAX_NAME.
    item = upload(client, media['a960'], name='  Main\ttheme\u202e  ' + 'x' * 300)
    assert item['name'] == 'Main theme ' + 'x' * (flow.MAX_NAME - len('Main theme '))
    untitled = upload(client, media['b1200'], name='')
    assert untitled['name'] == 'Untitled sound'
    picture_id = add_picture(media['toned48'], 48, True)
    listed = client.get('/api/projects/film-a/audio').json()['items']
    assert [i['id'] for i in listed] == [untitled['id'], item['id']] and all(i['kind'] == 'audio' for i in listed)
    # The video listing, which the existing pages read as picture, is unchanged.
    assert [i['id'] for i in client.get('/api/projects/film-a/videos').json()['items']] == [picture_id]
    url = item['audio_url']
    partial = client.get(url, headers={'Range': 'bytes=0-99'})
    assert partial.status_code == 206 and len(partial.content) == 100
    assert partial.headers['content-type'] == 'audio/wav'
    assert partial.headers['content-range'].startswith('bytes 0-99/')
    assert client.get(url, params={'download': True}).headers['content-disposition'].endswith(f'{item["id"]}.wav"')
    peaks = client.get(url + '/waveform').json()['peaks']
    assert peaks and max(peaks) == 1 and min(peaks) > 0.5  # a steady tone


def test_another_films_sound_is_not_found(setup, media):
    client = setup
    item = upload(client, media['a960'])
    assert client.get('/api/projects/film-b/audio').json()['items'] == []
    for path in (f'/film-media/{item["id"]}', f'/film-media/{item["id"]}/waveform'):
        assert client.get('/api/projects/film-b' + path).status_code == 404
    picture_id = add_picture(media['silent48'], 48, False, project='film-b')
    refused = post(client, 0, [insert(0, 'c1', picture_id, 0, 24), add_lane('music'),
                               add_lane_clip('music', 'm1', item['id'], 0, 24)], project='film-b')
    assert refused.status_code == 400 and 'is not a video or sound file in this film' in refused.json()['detail']
    assert client.post('/api/projects/no-such-film/audio', content=media['a960'].read_bytes()).status_code == 404


def test_a_file_without_sound_or_in_an_unsupported_container_is_refused_and_not_kept(setup, media, tmp_path, monkeypatch):
    client = setup
    stored = flow.folder('film-a')

    def refused(body, status, message):
        response = client.post('/api/projects/film-a/audio', content=body)
        assert response.status_code == status and message in response.json()['detail'], response.text
        assert not stored.exists() or not any(stored.iterdir())
    refused(media['silent48'].read_bytes(), 400, 'This file has no sound in it')
    refused(b'not a sound file at all', 400, 'This file is not a readable sound file')
    refused(b'', 400, 'This file is not a readable sound file')
    refused(encode(media['a960'], tmp_path/'tone.mka', '-c:a', 'flac').read_bytes(), 400, 'is not supported')
    monkeypatch.setattr(flow, 'MAX_UPLOAD_BYTES', 1000)
    refused(media['a960'].read_bytes(), 413, 'smaller than 250 MB')
    assert client.get('/api/projects/film-a/audio').json()['items'] == []


def test_sound_goes_on_audio_lanes_only(setup, media):
    client = setup
    picture_id = add_picture(media['toned48'], 48, True)
    sound_item = upload(client, media['a960'], name='Theme')
    built = post(client, 0, [insert(0, 'c1', picture_id, 0, 48), add_lane('music'), add_lane('dialogue', 'dialogue'),
                             add_lane('effects', 'effects'),
                             add_lane_clip('music', 'm1', sound_item['id'], 0, 24),
                             add_lane_clip('dialogue', 'd1', sound_item['id'], 0, 24),
                             add_lane_clip('effects', 'e1', picture_id, 0, 24)])  # a video's soundtrack
    assert built.status_code == 200, built.text
    assert built.json()['media'][sound_item['id']] == {
        'kind': 'audio', 'duration_s': sound_item['duration_s'], 'frames': 48, 'name': 'Theme',
        'sample_rate': RATE, 'channels': 2, 'codec': 'pcm_f32le', 'has_audio': True}
    on_primary = post(client, 1, [insert(1, 'c2', sound_item['id'], 0, 24)])
    assert on_primary.status_code == 400 and 'the primary storyline holds only video' in on_primary.json()['detail']
    on_video_lane = post(client, 1, [add_lane('overlay', 'video'), add_lane_clip('overlay', 'v1', sound_item['id'], 0, 24)])
    assert on_video_lane.status_code == 400 and 'a video lane holds only video' in on_video_lane.json()['detail']
    # A video lane with a clip cannot be exported yet; it is refused, not silently dropped.
    assert post(client, 1, [add_lane('overlay', 'video'), add_lane_clip('overlay', 'v1', picture_id, 0, 24)]).status_code == 200
    refused = client.post('/api/projects/film-a/exports')
    assert refused.status_code == 400 and 'Video lanes (picture overlays) cannot be exported yet' in refused.json()['detail']


# ---- the mix -------------------------------------------------------------------

def test_a_lane_clip_is_silent_before_its_start_and_present_from_it(setup, media):
    client = setup
    picture_id = add_picture(media['silent48'], 48, False)
    theme = upload(client, media['a960'])['id']
    sequence = build(client, [insert(0, 'c1', picture_id, 0, 48), add_lane('music'),
                              add_lane_clip('music', 'm1', theme, 0, 12, offset=17)])
    path = export(client)
    assert_lengths_match(path, duration(sequence))
    left, right = decode(path)
    for channel in (left, right):
        assert_starts_at(channel, 17 * FRAME, 0.5, 960)
        # It ends where frame 29 begins.
        assert rms(channel, 29 * FRAME + GAP, 48 * FRAME) < SILENT * 0.5
        assert level(channel, 27 * FRAME, 29 * FRAME - 200, 960) == pytest.approx(0.5, rel=LEVEL_TOLERANCE)


def test_an_anchored_lane_clip_moves_with_its_anchor_by_exactly_as_many_frames(setup, media):
    client = setup
    first, second = add_picture(media['silent48'], 48, False), add_picture(media['silent48'], 48, False)
    theme = upload(client, media['a960'])['id']
    build(client, [insert(0, 'c1', first, 0, 24), insert(1, 'c2', second, 0, 24), add_lane('music'),
                   add_lane_clip('music', 'm1', theme, 0, 12, offset=6, anchor_id='c2')])
    before = assert_starts_at(decode(export(client))[0], 30 * FRAME, 0.5, 960)
    build(client, [{'op': 'move_clip', 'clip_id': 'c2', 'index': 0}], base=1)
    after = assert_starts_at(decode(export(client))[0], 6 * FRAME, 0.5, 960)
    assert before - after == 24 * FRAME


def test_source_in_selects_that_part_of_the_source(setup, media):
    client = setup
    picture_id = add_picture(media['silent48'], 48, False)
    changes = upload(client, media['changes'])['id']
    # Source frames 12-36 are 0.5 s of 480 Hz, then 0.5 s of 1200 Hz.
    build(client, [insert(0, 'c1', picture_id, 0, 48), add_lane('music'),
                   add_lane_clip('music', 'm1', changes, 12, 36, offset=0),
                   add_lane('effects', 'effects'), add_lane_clip('effects', 'e1', changes, 24, 36, offset=36)])
    left = decode(export(client))[0]
    assert level(left, GAP, 12 * FRAME - 2 * GAP, 480) == pytest.approx(0.5, rel=LEVEL_TOLERANCE)
    assert level(left, GAP, 12 * FRAME - 2 * GAP, 1200) < SILENT * 0.5
    assert level(left, 12 * FRAME + 2 * GAP, 24 * FRAME - 2 * GAP, 1200) == pytest.approx(0.5, rel=LEVEL_TOLERANCE)
    assert level(left, 12 * FRAME + 2 * GAP, 24 * FRAME - 2 * GAP, 480) < SILENT * 0.5
    # From source frame 24 on, only the second tone.
    assert level(left, 36 * FRAME + 2 * GAP, 48 * FRAME - 2 * GAP, 1200) == pytest.approx(0.5, rel=LEVEL_TOLERANCE)
    assert level(left, 36 * FRAME + 2 * GAP, 48 * FRAME - 2 * GAP, 480) < SILENT * 0.5


def test_gain_fades_and_mute(setup, media):
    client = setup
    picture_id = add_picture(media['silent48'], 96, False)
    a, b = upload(client, media['a960'])['id'], upload(client, media['b1200'])['id']
    build(client, [insert(0, 'c1', picture_id, 0, 96), add_lane('music'), add_lane('effects', 'effects'),
                   add_lane_clip('music', 'loud', a, 0, 12, offset=0),
                   add_lane_clip('music', 'soft', a, 0, 12, offset=12, gain_db=-20.0),
                   add_lane_clip('music', 'faded', a, 0, 48, offset=24, fade_in=12, fade_out=12),
                   add_lane_clip('music', 'muted', a, 0, 24, offset=72, mute=True),
                   add_lane_clip('effects', 'heard', b, 0, 24, offset=72)])
    left = decode(export(client))[0]
    loud = level(left, GAP, 12 * FRAME - 2 * GAP, 960)
    soft = level(left, 12 * FRAME + 2 * GAP, 24 * FRAME - 2 * GAP, 960)
    assert loud == pytest.approx(0.5, rel=LEVEL_TOLERANCE)
    assert soft / loud == pytest.approx(0.1, rel=LEVEL_TOLERANCE)
    # Fade in over frames 24-36, full level to frame 60, fade out over 60-72.
    # A linear ramp's mean gain across frame k of a 12-frame fade is (k + 0.5) / 12.
    fade_in = [level(left, (24 + k) * FRAME, (25 + k) * FRAME, 960) for k in range(12)]
    fade_out = [level(left, (60 + k) * FRAME, (61 + k) * FRAME, 960) for k in range(12)]
    for k in range(12):
        assert fade_in[k] == pytest.approx(0.5 * (k + 0.5) / 12, abs=0.01), (k, fade_in)
        assert fade_out[k] == pytest.approx(0.5 * (11.5 - k) / 12, abs=0.01), (k, fade_out)
    assert fade_in == sorted(fade_in) and fade_out == sorted(fade_out, reverse=True)
    assert level(left, 36 * FRAME, 60 * FRAME, 960) == pytest.approx(0.5, rel=LEVEL_TOLERANCE)
    # The muted clip is absent; the clip in the other lane under it still plays.
    assert level(left, 72 * FRAME + 2 * GAP, 96 * FRAME - 2 * GAP, 960) < SILENT * 0.5
    assert level(left, 72 * FRAME + 2 * GAP, 96 * FRAME - 2 * GAP, 1200) == pytest.approx(0.5, rel=LEVEL_TOLERANCE)


def test_lanes_and_the_primary_soundtrack_mix_at_their_own_levels(setup, media):
    client = setup
    picture_id = add_picture(media['toned48'], 48, True)  # 480 Hz at 0.2
    music = upload(client, media['quiet960'])['id']  # 960 Hz at 0.2
    voice = upload(client, media['mono1200'])['id']  # 1200 Hz at 0.2, mono
    silent_video = add_picture(media['silent48'], 48, False)
    build(client, [insert(0, 'c1', picture_id, 0, 48), add_lane('music'), add_lane('dialogue', 'dialogue'),
                   add_lane('effects', 'effects'),
                   add_lane_clip('music', 'm1', music, 0, 48), add_lane_clip('dialogue', 'd1', voice, 0, 48),
                   add_lane_clip('effects', 'e1', silent_video, 0, 48)])  # a video without sound is silence
    for channel in decode(export(client)):
        for frequency in (480, 960, 1200):
            # Each at 0.2, not 0.2 / 3: summed at unity, and the mono voice is not 3 dB down.
            assert level(channel, 4 * FRAME, 44 * FRAME, frequency) == pytest.approx(0.2, rel=LEVEL_TOLERANCE), frequency


def test_a_videos_soundtrack_plays_from_a_lane(setup, media):
    client = setup
    picture_id = add_picture(media['silent48'], 48, False)
    toned = add_picture(media['toned48'], 48, True)  # 480 Hz at 0.2
    build(client, [insert(0, 'c1', picture_id, 0, 48), add_lane('effects', 'effects'),
                   add_lane_clip('effects', 'e1', toned, 0, 24, offset=24)])
    left = decode(export(client))[0]
    assert rms(left, 0, 24 * FRAME - GAP) < SILENT * 0.2
    assert level(left, 24 * FRAME + 2 * GAP, 48 * FRAME - 2 * GAP, 480) == pytest.approx(0.2, rel=LEVEL_TOLERANCE)


def test_the_limiter_leaves_a_quiet_mix_untouched_and_stops_clipping(setup, media, monkeypatch):
    client = setup
    picture_id = add_picture(media['silent48'], 48, False)
    louder = [upload(client, media['loud960'])['id'], upload(client, media['loud1200'])['id']]
    # 0.4 + 0.4: peaks below the limiter's ceiling.
    build(client, [insert(0, 'c1', picture_id, 0, 48), add_lane('music'), add_lane('effects', 'effects'),
                   add_lane_clip('music', 'm1', louder[0], 0, 48), add_lane_clip('effects', 'e1', louder[1], 0, 48)])
    limited = decode(export(client))
    limiter = flow.LIMITER
    monkeypatch.setattr(flow, 'LIMITER', 'anull')
    plain = decode(export(client))
    monkeypatch.setattr(flow, 'LIMITER', limiter)
    # The same samples reach the (deterministic) encoder with or without it.
    for with_limiter, without in zip(limited, plain):
        assert len(with_limiter) == len(without)
        assert max(abs(x - y) for x, y in zip(with_limiter, without)) < 1e-6
    assert level(limited[0], 4 * FRAME, 44 * FRAME, 960) == pytest.approx(0.4, rel=LEVEL_TOLERANCE)

    # Two full-scale tones in phase sum to twice full scale.
    full = upload(client, media['full960'])['id']
    build(client, [{'op': 'trim_lane_clip', 'lane_clip_id': 'm1', 'source_in': 0, 'source_out': 24},
                   {'op': 'trim_lane_clip', 'lane_clip_id': 'e1', 'source_in': 0, 'source_out': 24},
                   add_lane_clip('music', 'm2', full, 0, 24, offset=24),
                   add_lane_clip('effects', 'e2', full, 0, 24, offset=24)], base=1)
    left, right = decode(export(client))
    assert max(max(map(abs, left)), max(map(abs, right))) <= 1.0
    assert level(left, 28 * FRAME, 46 * FRAME, 960) > 0.85  # held near the ceiling, not silenced
    # Before the loud part the limiter has not acted, so the quiet tones keep their level.
    assert level(left, 2 * FRAME, 22 * FRAME, 1200) == pytest.approx(0.4, rel=LEVEL_TOLERANCE)


def test_lane_audio_past_the_end_of_the_film_is_cut(setup, media):
    client = setup
    picture_id = add_picture(media['silent48'], 48, False)
    long_theme = upload(client, media['long960'])['id']
    sequence = build(client, [insert(0, 'c1', picture_id, 0, 48), add_lane('music'), add_lane('effects', 'effects'),
                              add_lane_clip('music', 'm1', long_theme, 0, 60, offset=36, fade_out=12),
                              add_lane_clip('effects', 'at-end', long_theme, 0, 24, offset=48),
                              add_lane_clip('effects', 'after-end', long_theme, 0, 24, offset=72)])
    path = export(client)
    assert duration(sequence) == 48
    assert_lengths_match(path, 48)
    left = decode(path)[0]
    assert len(left) == pytest.approx(48 * FRAME, abs=1024)
    assert_starts_at(left, 36 * FRAME, 0.5, 960)
    # Still at full level up to the cut: the clip's fade-out lies beyond it.
    assert level(left, 40 * FRAME, 48 * FRAME - 2 * GAP, 960) == pytest.approx(0.5, rel=LEVEL_TOLERANCE)


def test_lane_position_is_exact_at_30000_1001(setup, media):
    client = setup
    picture_id = add_picture(media['silent48'], 48, False)
    theme = upload(client, media['a960'])['id']
    rate = (30000, 1001)
    sequences.commit('film-a', 0, Sequence.from_dict({
        'version': 2, 'rate': {'num': rate[0], 'den': rate[1]},
        'canvas': {'aspect_ratio': '1:1', 'fit': 'contain', 'resolution': '480p'},
        'primary': [{'id': 'c1', 'takes': [{'media_id': picture_id, 'source_in': 0, 'source_out': 50}],
                     'active': 0, 'mute': False, 'gain_db': 0.0}],
        'lanes': [{'id': 'music', 'kind': 'music', 'name': 'Music', 'clips': [
            {'id': 'm1', 'media_id': theme, 'source_in': 0, 'source_out': 15, 'anchor_id': 'c1', 'offset': 17,
             'gain_db': 0.0, 'fade_in': 0, 'fade_out': 0, 'mute': False}]}]}), 'commands')
    path = export(client)
    assert_lengths_match(path, 50, rate)
    left = decode(path)[0]
    start = flow.sample_at(17, FrameRate(*rate))
    assert start == 27227  # 17 * 48000 * 1001 / 30000 = 27227.2
    assert_starts_at(left, start, 0.5, 960)
    end = flow.sample_at(32, FrameRate(*rate))
    assert rms(left, end + GAP, end + 20 * GAP) < SILENT * 0.5
