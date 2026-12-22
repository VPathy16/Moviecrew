"""The final-edit page: how it and its modules are served, and its JS tests."""
import importlib
import re
import shutil
import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from moviecrew import projects
from moviecrew.crew import MovieCrew
from moviecrew.image import MockImageProvider
from moviecrew.mock import MockLLMClient
from moviecrew.portal import edit_page
from moviecrew.portal import film_workflow as flow
from moviecrew.render import FakeRenderClient
from moviecrew.studio import Stage, StudioSession

portal = importlib.import_module('moviecrew.portal.app')

REPO = Path(__file__).resolve().parents[1]
EDIT_DIR = REPO / 'moviecrew' / 'portal' / 'static' / 'edit'
MODULES = ['app.js', 'model.js', 'store.js', 'transport.js', 'timeline.js', 'viewer.js', 'browser.js',
           'inspector.js', 'keys.js', 'media.js']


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
    yield TestClient(portal.app), fake, portal._sessions['film-a'], tmp_path
    portal._sessions.pop('film-a', None)
    portal._sessions.pop('film-b', None)


def test_page_is_served_as_html_with_and_without_a_film(setup):
    client = setup[0]
    for url in ('/edit', '/edit?project=film-a', '/edit?project=no-such-film'):
        response = client.get(url)
        assert response.status_code == 200
        assert response.headers['content-type'].startswith('text/html')
        assert '<script type="module" src="/edit/static/app.js">' in response.text


@pytest.mark.parametrize('name', MODULES)
def test_each_module_is_served_as_javascript(setup, name):
    response = setup[0].get(f'/edit/static/{name}')
    assert response.status_code == 200, name
    assert response.headers['content-type'].startswith('text/javascript')
    assert response.text == (EDIT_DIR / name).read_text()


def test_stylesheet_and_index_media_types(setup):
    client = setup[0]
    css = client.get('/edit/static/edit.css')
    assert css.status_code == 200 and css.headers['content-type'].startswith('text/css')
    html = client.get('/edit/static/index.html')
    assert html.status_code == 200 and html.headers['content-type'].startswith('text/html')


@pytest.mark.parametrize('path', [
    '/edit/static/../app.py',
    '/edit/static/..%2Fapp.py',
    '/edit/static/%2E%2E%2Fapp.py',
    '/edit/static/..%2F..%2Fapp.py',
    '/edit/static/..%5Capp.py',
    '/edit/static/%2e%2e',
    '/edit/static/%2e',
    '/edit/static/',
    '/edit/static/nope.js',
    '/edit/static/model.js.map',
    '/edit/static/MODEL.JS',
    '/edit/static/package.json',
    '/edit/static/edit_page.py',
    '/edit/static/%00model.js',
    '/edit/static/model.js%00',
    '/edit/static/..%2F..%2Fstudio.html',
    '/edit/static/..%2F..%2F..%2Fsequence.py',
    '/edit/static//etc/passwd',
    '/edit/static/%2Fetc%2Fpasswd',
])
def test_traversal_and_unknown_names_are_404(setup, path):
    response = setup[0].get(path)
    assert response.status_code == 404, path
    assert 'MovieCrew' not in response.text and 'import' not in response.text


@pytest.mark.parametrize('name', ['..', '.', '', '../app.py', '..\\app.py', '../../app.py', '/etc/passwd',
                                  'sub/model.js', 'model.js/', '.hidden.js', '../static/studio.html'])
def test_names_the_http_client_would_normalise_are_refused_by_the_handler(name):
    # httpx resolves '..' segments before sending, so call the handler directly.
    with pytest.raises(edit_page.HTTPException) as caught:
        edit_page.edit_static(name)
    assert caught.value.status_code == 404


def test_only_files_directly_inside_the_folder_are_listed():
    served = edit_page.served_files()
    assert set(MODULES) | {'edit.css', 'index.html'} <= set(served)
    for name, path in served.items():
        assert path.parent == EDIT_DIR and path.name == name
        assert path.suffix in edit_page.MEDIA_TYPES
    assert 'package.json' not in served


def test_every_module_import_resolves_to_a_served_file():
    served = edit_page.served_files()
    for name in served:
        if not name.endswith('.js'):
            continue
        source = (EDIT_DIR / name).read_text()
        for target in re.findall(r"""from\s+['"]([^'"]+)['"]""", source):
            assert target.startswith('./'), f'{name} imports {target}: only sibling modules, no packages'
            assert target[2:] in served, f'{name} imports {target}, which is not served'


def test_no_request_leaves_the_machine():
    # The app runs offline on localhost: no CDN, no remote fonts or scripts.
    for path in EDIT_DIR.iterdir():
        if path.suffix in ('.js', '.css', '.html'):
            text = path.read_text()
            assert not re.search(r'https?://', text), f'{path.name} refers to a remote URL'
            assert '@import' not in text


def test_server_strings_never_go_through_innerHTML():
    for path in EDIT_DIR.glob('*.js'):
        text = path.read_text()
        assert 'innerHTML' not in text and 'outerHTML' not in text and 'insertAdjacentHTML' not in text, path.name


def test_the_old_editor_is_still_served(setup):
    client = setup[0]
    assert client.get('/editor.js').status_code == 200
    assert client.get('/studio').status_code == 200


def test_the_studio_design_system_is_served(setup):
    client = setup[0]
    css = client.get('/studio.css')
    assert css.status_code == 200 and css.headers['content-type'].startswith('text/css')
    assert '/fonts/inter.woff2' in css.text
    assert client.get('/fonts/inter.woff2').status_code == 200
    assert '/fonts/bricolage.woff2' in css.text
    # Both themes are defined, and both pages carry the switch.
    assert ':root[data-theme=dark]' in css.text
    assert 'id="theme-toggle"' in client.get('/studio').text
    assert 'id="theme-toggle"' in client.get('/edit?project=missing').text or 'id="theme-toggle"' in (EDIT_DIR / 'index.html').read_text()
    assert client.get('/edit/static/theme.js').status_code == 200
    assert client.get('/fonts/bricolage.woff2').status_code == 200
    page = client.get('/studio').text
    assert 'href="/studio.css"' in page
    # Every icon the page asks for, in markup or from script, is in its sprite.
    defined = set(re.findall(r'<symbol id="i-([a-z-]+)"', page))
    asked = set(re.findall(r'href="#i-([a-z-]+)"', page)) | set(re.findall(r"icon\('([a-z-]+)'\)", page))
    assert asked and asked <= defined, asked - defined


def test_the_timeline_has_a_right_click_menu(setup):
    client = setup[0]
    page = (EDIT_DIR / 'index.html').read_text()
    for row in ('menu-blade', 'menu-take', 'menu-mute', 'menu-delete', 'menu-frame-character'):
        assert f'id="{row}"' in page
    # Every row carries an icon that exists in the page's sprite.
    menu = page[page.index('id="clip-menu"'):page.index('<dialog')]
    icons = set(re.findall(r'<use href="#(i-[a-z-]+)"', menu))
    assert len(icons) == 14 and all(f'<symbol id="{name}"' in page for name in icons)
    assert client.get('/edit/static/menu.js').status_code == 200


def test_javascript_tests_pass():
    node = shutil.which('node')
    if node is None:
        pytest.skip('node is not on PATH')
    # Files are named one by one and the reporter is fixed: newer Node no
    # longer takes a directory here, and its default reporter differs when
    # output is not a terminal, so neither may be left to the Node version.
    files = sorted(str(path.relative_to(REPO)) for path in (REPO / 'tests' / 'js').glob('*.test.mjs'))
    assert files, 'no JavaScript test files were found'
    result = subprocess.run([node, '--test', '--test-reporter=tap', *files], cwd=REPO,
                            capture_output=True, text=True, timeout=300)
    assert result.returncode == 0, result.stdout[-6000:] + result.stderr[-3000:]
    assert re.search(r'^# fail 0$', result.stdout, re.M), result.stdout[-3000:]
    passed = re.search(r'^# pass (\d+)$', result.stdout, re.M)
    assert passed and int(passed.group(1)) > 0, result.stdout[-3000:]


def test_the_timeline_editor_has_the_ai_tools():
    """One editor: extend, connect, regenerate, expand and upscale live on the timeline."""
    page = (EDIT_DIR / 'index.html').read_text()
    script = (EDIT_DIR / 'ai.js').read_text()
    for tool in ('extend-before', 'extend-after', 'connect', 'regenerate', 'expand', 'upscale'):
        assert f'id="menu-{tool}"' in page
        assert f"'{tool}'" in script or f'{tool}:' in script
    for needed in ('id="ai-dialog"', 'id="ai-jobs"', 'id="ai-tools"', 'id="i-sparkles"', 'id="i-upscale"'):
        assert needed in page
    for endpoint in ('/extension-boundary', '/video-models', '/video-estimate', '/videos', '/enhancement-options', '/enhancements'):
        assert endpoint in script
    # Extend opens with the neighbouring planned shot's prompt when there is one.
    assert "boundary?.suggested_prompt" in script and "el.prompt.value = boundary.suggested_prompt;" in script
    # A result is only ever put in the film by a command the person asks for.
    assert "op: 'add_take'" in script and "op: 'insert_clip'" in script


def test_a_new_clip_can_be_made_from_character_references_alone():
    """New clip: character references, no start or end frame, inserted after the selected clip."""
    page = (EDIT_DIR / 'index.html').read_text()
    script = (EDIT_DIR / 'ai.js').read_text()
    app = (EDIT_DIR / 'app.js').read_text()
    for needed in ('id="new-clip"', 'id="menu-new-clip"', 'id="ai-refs-box"', 'id="ai-refs"', 'id="i-person"'):
        assert needed in page
    assert "ai.open('new-clip', selectedClip)" in app
    # Providers ignore references once a frame is pinned, so none is sent.
    assert "reference_mode: 'character', reference_ids: pickedRefs()" in script
    assert "frame_id: ''" in script
    assert "if (tool === 'new-clip') return model.character_references;" in script


def test_the_studio_final_edit_step_opens_the_timeline_editor():
    studio = (EDIT_DIR.parent / 'studio.html').read_text()
    assert "$('nav-edit').onclick=openEditor" in studio
    assert "location.href='/edit?project='" in studio
    # "Add to final edit" writes to the timeline, not the older cut.
    assert "/sequence'" in studio and "op:'insert_clip'" in studio


def test_the_timeline_editor_has_sound_rows():
    """Music, dialogue and effects rows, a Sounds tab and an inspector, driven by lane commands."""
    page = (EDIT_DIR / 'index.html').read_text()
    script = (EDIT_DIR / 'sound.js').read_text()
    for kind in ('music', 'dialogue', 'effects'):
        assert f'class="tl-lane" data-kind="{kind}"' in page
        assert f'id="add-{kind}"' in page
    for needed in ('id="tab-sounds"', 'id="sound-upload"', 'id="sound-inspector"', 'id="i-music"'):
        assert needed in page
    from moviecrew.sequence import COMMAND_OPS
    sent = set(re.findall(r"op: '([a-z_]+)'", script))
    assert {'add_lane', 'add_lane_clip', 'move_lane_clip', 'trim_lane_clip', 'remove_lane_clip',
            'set_lane_clip_gain', 'set_lane_clip_fades', 'set_lane_clip_mute'} <= sent
    assert sent <= set(COMMAND_OPS)


def test_the_storyboard_can_play_an_animatic():
    studio = (EDIT_DIR.parent / 'studio.html').read_text()
    for needed in ('id="watch-animatic"', 'id="animatic-dialog"', 'id="animatic-video"', "'/animatic','POST'"):
        assert needed in studio


def test_the_video_form_can_follow_the_animatic_camera():
    studio = (EDIT_DIR.parent / 'studio.html').read_text()
    for needed in ('id="video-camera"', 'camera_reference_id:', 'function shotAnimatic()', 'm?.camera_reference', 'id="video-camera-warning"', "$('video-camera-warning').hidden=!$('video-camera').checked"):
        assert needed in studio


def test_a_new_clip_can_copy_the_motion_of_a_timeline_clip():
    page = (EDIT_DIR / 'index.html').read_text()
    script = (EDIT_DIR / 'ai.js').read_text()
    assert 'id="ai-motion-box"' in page and 'id="ai-motion"' in page
    assert 'motion_of: motion' in script
    # Only models that take a reference video can copy motion.
    assert 'model.camera_reference' in script


def test_extensions_can_keep_faces_on_model():
    """Extend before/after can redraw the boundary frame so its people match the character references."""
    page = (EDIT_DIR / 'index.html').read_text()
    script = (EDIT_DIR / 'ai.js').read_text()
    for needed in ('id="ai-faces"', 'id="ai-face-refs"', 'id="ai-faces-match"', 'id="ai-faces-undo"'):
        assert needed in page
    assert "'/match-faces'" in script


def test_several_versions_can_be_made_at_once():
    """One AI request can make up to three versions; once one is used, the others join that clip as takes."""
    page = (EDIT_DIR / 'index.html').read_text()
    script = (EDIT_DIR / 'ai.js').read_text()
    assert 'id="ai-count"' in page and 'id="ai-count-box"' in page
    assert 'placeSiblings' in script and 'Add as another take' in script


def test_a_video_can_be_imported_straight_onto_the_timeline():
    page = (EDIT_DIR / 'index.html').read_text()
    script = (EDIT_DIR / 'import.js').read_text()
    assert 'id="import-video"' in page and 'id="import-file"' in page
    assert '/upload-video' in script


def test_clips_can_start_scenes_and_transitions():
    page = (EDIT_DIR / 'index.html').read_text()
    inspector = (EDIT_DIR / 'inspector.js').read_text()
    app = (EDIT_DIR / 'app.js').read_text()
    assert 'id="scene-jump"' in page and 'id="viewer-veil"' in page
    assert "op: 'set_clip_scene'" in inspector and "op: 'set_clip_transition'" in inspector
    assert 'previousScene' in app and 'nextScene' in app and 'fadeLevel' in app
    # Extensions leave out the frame the film already shows.
    assert 'seamTake' in (EDIT_DIR / 'ai.js').read_text()


def test_the_story_row_shows_shots_lines_and_what_is_left_to_make():
    page = (EDIT_DIR / 'index.html').read_text()
    story = (EDIT_DIR / 'story.js').read_text()
    app = (EDIT_DIR / 'app.js').read_text()
    assert 'id="tl-story"' in page and 'id="story-pop"' in page
    assert "op: 'set_clip_story_shot'" in story and 'Still to make' in story and 'Regenerate with this line spoken' in story
    assert 'subtitles: story.subtitles' in app
