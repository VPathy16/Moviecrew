"""Create a demo film for reviewing the final-edit page (`/edit`).

No model provider is involved: the film is planned by the mock crew, and its
videos are synthesised with ffmpeg's lavfi sources. Every clip

* has a different length, background and colour (one is portrait, 9:16);
* shows its own frame number in a large counter, so every frame differs and
  a trim or cut can be checked to the frame by eye;
* carries a steady tone at its own pitch, so cuts and mutes can be heard.

It also saves a legacy cut (seconds, as the old editor stores it) using three
of the clips, then opens it through the sequence API, which migrates it, and
adds a second take to one clip.

Re-runnable: every run deletes the demo film's media, cut and edit history
and recreates them with the same ids. Only the film `editor-demo` is
touched, and only under the projects root named by MOVIECREW_PROJECTS_ROOT,
which must be set explicitly.

    MOVIECREW_PROJECTS_ROOT=/tmp/mc-demo .venv/bin/python scripts/seed_editor_demo.py
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import time
import uuid
from pathlib import Path

PROJECT_ID = 'editor-demo'
TITLE = 'Editor demo reel'
NAMESPACE = uuid.UUID('6f1f8f3e-61b8-4c58-9d0e-0d6f8e7f2a10')
RATE = 24

# key, shot description, seconds, width, height, lavfi picture source, tone Hz
CLIPS = [
    ('bars', 'Colour bars with a 440 Hz tone', 4.0, 640, 360, 'smptebars=size=640x360:rate=24', 440),
    ('pattern', 'Moving test pattern with a 523 Hz tone', 6.0, 640, 360, 'testsrc2=size=640x360:rate=24', 523),
    ('ember', 'Coral field, a box sweeping across, 659 Hz', 3.0, 640, 360, 'color=c=0xF27656:size=640x360:rate=24', 659),
    ('slate', 'Blue field, a box sweeping across, 784 Hz', 5.0, 640, 360, 'color=c=0x2A6F97:size=640x360:rate=24', 784),
    ('portrait', 'Portrait test pattern (9:16) with a 330 Hz tone', 4.5, 360, 640, 'testsrc2=size=360x640:rate=24', 330),
    ('pattern-b', 'RGB pattern, a second take of the moving pattern, 587 Hz', 3.5, 640, 360, 'rgbtestsrc=size=640x360:rate=24', 587),
]
# The shot each clip belongs to (the last one is another take of shot 2).
SHOT_OF = {'bars': 0, 'pattern': 1, 'ember': 2, 'slate': 3, 'portrait': 4, 'pattern-b': 1}
# The legacy cut: (clip key, start s, end s, mute).
LEGACY_CUT = [('bars', 0.5, 3.5, False), ('pattern', 1.0, 5.0, False), ('ember', 0.0, 3.0, False)]
# A second take for the second clip of the cut.
TAKE_FOR = ('legacy-clip-2', 'pattern-b')


def item_id(key: str) -> str:
    return str(uuid.uuid5(NAMESPACE, f'{PROJECT_ID}/{key}'))


def fail(message: str) -> None:
    print(f'error: {message}', file=sys.stderr)
    sys.exit(1)


def render_clip(path: Path, source: str, seconds: float, width: int, height: int, tone: int) -> None:
    """A clip with a frame counter (frame n shows "n") over `source`, plus a tone."""
    # testsrc at 1 fps shows a seconds counter; re-timed to one counter frame
    # per video frame it shows the frame number. Its counter box is cropped
    # and laid over the picture. A box sweeping one step per frame keeps flat
    # colour sources visibly moving too.
    scale = '' if width >= 640 else ',scale=196:80'
    graph = (
        f'[1:v]settb=1/{RATE},setpts=N,crop=262:108:316:126{scale}[counter];'
        f"[0:v]drawbox=x='mod(t*192,iw-40)':y=ih-56:w=40:h=40:color=white@0.9:t=fill[moving];"
        f'[moving][counter]overlay=x=16:y=16:shortest=1,format=yuv420p[v]'
    )
    subprocess.run([
        'ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'lavfi', '-i', source,
        '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=1',
        '-f', 'lavfi', '-i', f'sine=frequency={tone}:sample_rate=48000',
        '-filter_complex', graph, '-map', '[v]', '-map', '2:a',
        '-t', f'{seconds}', '-r', str(RATE),
        '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '96k', '-ac', '2', '-movflags', '+faststart', str(path),
    ], check=True)


def main() -> None:
    root = os.environ.get('MOVIECREW_PROJECTS_ROOT')
    if not root:
        fail('set MOVIECREW_PROJECTS_ROOT to the projects folder to create the demo film in '
             '(for example a fresh temporary directory), then run this again.')
    if not shutil.which('ffmpeg') or not shutil.which('ffprobe'):
        fail('ffmpeg and ffprobe are needed to make the demo clips.')
    root_path = Path(root).expanduser().resolve()
    os.environ['MOVIECREW_PROJECTS_ROOT'] = str(root_path)

    # Imported after the environment is settled: the library reads it per call.
    from moviecrew import projects
    from moviecrew.crew import MovieCrew
    from moviecrew.image import MockImageProvider
    from moviecrew.mock import MockLLMClient
    from moviecrew.portal import film_workflow as flow
    from moviecrew.schema import Shot
    from moviecrew.studio import Stage, StudioSession

    # ---- reset ---------------------------------------------------------------
    session_dir = projects.root() / PROJECT_ID
    shutil.rmtree(session_dir, ignore_errors=True)
    flow.init()
    with flow.db() as conn:
        conn.execute('DELETE FROM film_items WHERE project=?', (PROJECT_ID,))
        conn.execute('DELETE FROM film_cuts WHERE project=?', (PROJECT_ID,))
        exists = conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='film_sequences'").fetchone()
        if exists:
            conn.execute('DELETE FROM film_sequences WHERE project=?', (PROJECT_ID,))

    # ---- the film --------------------------------------------------------------
    project = MovieCrew(MockLLMClient()).make('A short reel for checking the film editor.')
    project.title = TITLE
    scene = project.scenes[0]
    template = scene.shots[0]
    shots = []
    for index in range(5):
        description = next(d for key, d, *_ in CLIPS if SHOT_OF[key] == index)
        shots.append(Shot(id=f'{scene.id}-demo{index + 1}', scene_id=scene.id, description=description,
                          duration_s=5.0, camera_move=template.camera_move, lens=template.lens,
                          framing=template.framing, cut_reason='' if index == 0 else 'reveal'))
    scene.shots = shots
    for extra in project.scenes[1:]:
        extra.shots = []
    project.scenes = [scene]
    if project.render_plan is not None:
        project.render_plan.order = [shot.id for shot in shots]
        project.render_plan.intents = []
        project.render_plan.chains = []
        project.render_plan.flags = []
    session = StudioSession(PROJECT_ID, Stage.SHOT_DEFS, project, str(session_dir), MockImageProvider(), backend='mock')
    session.produce()
    projects.save(session)

    # ---- the videos --------------------------------------------------------------
    media_dir = session_dir / 'film_media'
    media_dir.mkdir(parents=True, exist_ok=True)
    created = time.time()
    for order, (key, description, seconds, width, height, source, tone) in enumerate(CLIPS):
        identifier = item_id(key)
        path = media_dir / f'{identifier}.mp4'
        render_clip(path, source, seconds, width, height, tone)
        duration, has_audio, probed_w, probed_h = flow.probe(path)
        flow.put({'id': identifier, 'project': PROJECT_ID, 'kind': 'video', 'status': 'complete',
                  'shot_id': shots[SHOT_OF[key]].id, 'duration_s': duration, 'width': probed_w, 'height': probed_h,
                  'has_audio': has_audio, 'path': str(path), 'created': created + order,
                  'model': 'Demo clip (ffmpeg test source)', 'backend': 'upload', 'offline': False,
                  'prompt': description})

    # ---- a legacy cut, as the old editor saved it -----------------------------------
    legacy = {'clips': [{'id': f'legacy-clip-{n}', 'video_id': item_id(key), 'start': start, 'end': end, 'mute': mute}
                        for n, (key, start, end, mute) in enumerate(LEGACY_CUT, start=1)],
              'aspect_ratio': '16:9', 'fit': 'contain', 'resolution': '720p'}
    with flow.db() as conn:
        conn.execute('INSERT INTO film_cuts VALUES (?,?) ON CONFLICT(project) DO UPDATE SET payload=excluded.payload',
                     (PROJECT_ID, json.dumps(legacy)))

    # ---- open it in the sequence API and add a second take -----------------------------
    from fastapi.testclient import TestClient
    from moviecrew.portal.app import app

    client = TestClient(app)
    opened = client.get(f'/api/projects/{PROJECT_ID}/sequence')
    if opened.status_code != 200:
        fail(f'the sequence API could not open the demo film: {opened.status_code} {opened.text}')
    revision = opened.json()['revision']
    clip_id, take_key = TAKE_FOR
    frames = opened.json()['media'][item_id(take_key)] if item_id(take_key) in opened.json()['media'] else None
    take_frames = frames['frames'] if frames else round(dict((k, s) for k, _, s, *_ in CLIPS)[take_key] * RATE)
    added = client.post(f'/api/projects/{PROJECT_ID}/sequence/commands', json={
        'base_revision': revision, 'request_id': f'seed-{uuid.uuid4().hex}', 'label': 'Seed: second take',
        'commands': [{'op': 'add_take', 'clip_id': clip_id,
                      'take': {'media_id': item_id(take_key), 'source_in': 0, 'source_out': take_frames}}]})
    if added.status_code != 200:
        fail(f'could not add the second take: {added.status_code} {added.text}')
    sequence = added.json()['sequence']
    videos = client.get(f'/api/projects/{PROJECT_ID}/videos').json()['items']
    page = client.get('/edit')
    if page.status_code != 200:
        fail('the /edit page is not served; is the edit router registered in app.py?')

    # ---- what to do next ------------------------------------------------------------------
    python = sys.executable
    print(f'Demo film "{TITLE}" ({PROJECT_ID}) is ready under {root_path}:')
    print(f'  {len(videos)} finished videos, one portrait; a legacy cut of {len(LEGACY_CUT)} clips migrated '
          f'to revision {added.json()["revision"]}; clip 2 holds {len(sequence["primary"][1]["takes"])} takes.')
    print()
    print('Start the server:')
    print(f'  MOVIECREW_PROJECTS_ROOT={root_path} {python} -m moviecrew.portal')
    print()
    print('Then open:')
    print(f'  http://127.0.0.1:8000/edit?project={PROJECT_ID}')


if __name__ == '__main__':
    main()
