"""The studio as an installable app, and the access code that guards it on a network."""

import json

import pytest
from fastapi.testclient import TestClient

from moviecrew import mcp_server
from moviecrew.portal import __main__ as launcher
from moviecrew.portal import access
from moviecrew.portal.app import app
from moviecrew.portal.pwa import APP_DIR

CODE = 'lighthouse-42'


@pytest.fixture
def client():
    return TestClient(app, follow_redirects=False)


@pytest.fixture
def guarded(monkeypatch, client):
    monkeypatch.setenv(access.ENV, CODE)
    access._failures.clear()
    yield client
    access._failures.clear()


# ---- installable -------------------------------------------------------------------------------


def test_the_manifest_describes_an_installable_app_whose_icons_exist(client):
    answer = client.get('/manifest.webmanifest')
    assert answer.status_code == 200 and answer.headers['content-type'].startswith('application/manifest+json')
    manifest = answer.json()
    assert manifest['display'] == 'standalone' and manifest['start_url'] == '/' and manifest['scope'] == '/'
    assert manifest['name'] and manifest['short_name']
    sizes = {(icon['sizes'], icon['purpose']) for icon in manifest['icons']}
    assert {('192x192', 'any'), ('512x512', 'any'), ('512x512', 'maskable')} <= sizes
    for icon in manifest['icons']:
        image = client.get(icon['src'])
        assert image.status_code == 200 and image.headers['content-type'] == 'image/png'
        width = int.from_bytes(image.content[16:20], 'big')  # a PNG states its width here
        assert image.content[:8] == b'\x89PNG\r\n\x1a\n' and f'{width}x{width}' == icon['sizes']


def test_the_service_worker_is_served_from_the_root_and_caches_only_the_offline_page(client):
    answer = client.get('/sw.js')
    assert answer.status_code == 200 and 'javascript' in answer.headers['content-type']
    assert answer.headers['cache-control'] == 'no-cache'
    worker = answer.text
    assert "event.request.mode !== 'navigate'" in worker and '/app/offline.html' in worker
    assert 'cache.put' not in worker and 'addAll' not in worker  # nothing of a film is ever kept
    assert client.get('/app/offline.html').status_code == 200


@pytest.mark.parametrize('page', ['/', '/studio', '/edit'])
def test_every_page_links_the_manifest_and_registers_the_worker(client, page):
    answer = client.get(page)
    assert answer.headers['cache-control'] == 'no-cache'  # or the phone opens a stale page when the studio is off
    text = answer.text
    for needed in ('rel="manifest" href="/manifest.webmanifest"', 'rel="apple-touch-icon" href="/app/apple-touch-icon.png"',
                   'src="/app/pwa.js"', 'name="viewport"'):
        assert needed in text
    assert "register('/sw.js')" in client.get('/app/pwa.js').text


def test_only_the_app_files_are_served_from_the_app_folder(client):
    assert client.get('/app/manifest.webmanifest').status_code == 404  # has its own address
    assert client.get('/app/nope.png').status_code == 404
    assert client.get('/app/..%2Fstudio.html').status_code == 404
    served = {path.name for path in APP_DIR.iterdir()}
    assert {'sw.js', 'pwa.js', 'offline.html', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png',
            'icon-maskable-512.png', 'apple-touch-icon.png'} == served
    for name in ('sw.js', 'pwa.js', 'offline.html'):
        text = (APP_DIR / name).read_text()
        assert 'http://' not in text and 'https://' not in text and 'innerHTML' not in text


# ---- the access code ---------------------------------------------------------------------------


def test_without_a_code_the_studio_is_open_as_before(client):
    assert client.get('/api/projects').status_code == 200
    assert client.get('/login').status_code == 303 and client.get('/login').headers['location'] == '/'


def test_with_a_code_pages_go_to_sign_in_and_the_api_is_refused(guarded):
    page = guarded.get('/edit?project=abc', headers={'accept': 'text/html'})
    assert page.status_code == 303 and page.headers['location'] == '/login?next=%2Fedit%3Fproject%3Dabc'
    for method, path in (('get', '/api/projects'), ('get', '/api/health'), ('get', '/studio.css'), ('post', '/mcp'), ('post', '/api/plan')):
        answer = getattr(guarded, method)(path)
        assert answer.status_code == 401 and 'access code' in answer.json()['error']
    # What a phone needs to install the app stays readable.
    for path in ('/manifest.webmanifest', '/sw.js', '/app/icon-192.png', '/app/offline.html', '/login'):
        assert guarded.get(path).status_code == 200


def test_the_right_code_signs_in_and_the_cookie_never_holds_the_code(guarded):
    wrong = guarded.post('/login', content='code=nope&next=/edit', headers={'content-type': 'application/x-www-form-urlencoded'})
    assert wrong.status_code == 401 and 'not right' in wrong.text and access.COOKIE not in wrong.cookies
    right = guarded.post('/login', content=f'code={CODE}&next=%2Fedit%3Fproject%3Dabc', headers={'content-type': 'application/x-www-form-urlencoded'})
    assert right.status_code == 303 and right.headers['location'] == '/edit?project=abc'
    cookie = right.headers['set-cookie']
    assert 'HttpOnly' in cookie and 'samesite=lax' in cookie.lower() and CODE not in cookie
    assert guarded.get('/api/projects').status_code == 200  # the client kept the cookie
    assert guarded.get('/', headers={'accept': 'text/html'}).status_code == 200


def test_a_forged_cookie_or_wrong_header_is_refused_and_the_header_works(guarded):
    assert guarded.get('/api/projects', headers={'cookie': access.COOKIE + '=' + 'x' * 64}).status_code == 401
    assert guarded.get('/api/projects', headers={'cookie': access.COOKIE + '=' + CODE}).status_code == 401
    assert guarded.get('/api/projects', headers={'X-MovieCrew-Access': 'nope'}).status_code == 401
    assert guarded.get('/api/projects', headers={'X-MovieCrew-Access': CODE}).status_code == 200


def test_sign_in_only_returns_to_this_studio_and_pauses_after_many_wrong_codes(guarded):
    form = {'content-type': 'application/x-www-form-urlencoded'}
    for target in ('https%3A%2F%2Fevil.example', '%2F%2Fevil.example', 'evil'):
        assert guarded.post('/login', content=f'code={CODE}&next={target}', headers=form).headers['location'] == '/'
    guarded.cookies.clear()
    for _ in range(access.MAX_FAILURES):
        assert guarded.post('/login', content='code=nope', headers=form).status_code == 401
    assert guarded.post('/login', content=f'code={CODE}', headers=form).status_code == 429  # even the right one waits


def test_listening_beyond_this_machine_needs_a_code(monkeypatch):
    monkeypatch.delenv(access.ENV, raising=False)
    monkeypatch.delenv(launcher.HOST_ENV, raising=False)
    assert launcher.listen_host() == '127.0.0.1'
    monkeypatch.setenv(launcher.HOST_ENV, '0.0.0.0')
    with pytest.raises(SystemExit, match=access.ENV):
        launcher.listen_host()
    monkeypatch.setenv(access.ENV, 'short')
    with pytest.raises(SystemExit, match='at least 8'):
        launcher.listen_host()
    monkeypatch.setenv(access.ENV, CODE)
    assert launcher.listen_host() == '0.0.0.0'
    monkeypatch.setenv(launcher.HOST_ENV, '::1')
    monkeypatch.delenv(access.ENV)
    assert launcher.listen_host() == '::1'


def test_the_mcp_client_sends_the_code(monkeypatch):
    seen = {}

    class Answer:
        status = 200
        def read(self): return json.dumps({'ok': True}).encode()
        def __enter__(self): return self
        def __exit__(self, *exc): return False

    def fake_open(request, timeout):
        seen['headers'] = dict(request.header_items())
        return Answer()

    monkeypatch.setattr(mcp_server.urllib.request, 'urlopen', fake_open)
    send = mcp_server.http_transport('http://studio.test')
    monkeypatch.delenv(access.ENV, raising=False)
    send('GET', '/api/projects', None)
    assert not any(name.lower() == access.HEADER for name in seen['headers'])
    monkeypatch.setenv(access.ENV, CODE)
    send('GET', '/api/projects', None)
    assert {name.lower(): value for name, value in seen['headers'].items()}[access.HEADER] == CODE
