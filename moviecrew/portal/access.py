"""An optional access code for the whole studio.

The studio has no accounts: on its own machine, whoever can open it may use
it, which is right while it only listens on that machine. Reaching it from a
phone means other devices can reach it too, and the studio can spend money
through a connected provider. So when `MOVIECREW_ACCESS_CODE` is set, every
request needs the code:

* a browser is sent to `/login`, and after the right code carries a cookie
  for 30 days (the cookie holds a digest of the code, never the code);
* a program sends the code in the `X-MovieCrew-Access` header (the MCP
  server does this itself from the same environment variable).

The files that make the app installable (`pwa.py`) stay open: they hold
nothing private. With no code set this module does nothing at all.
"""

from __future__ import annotations

import hashlib
import hmac
import html
import os
import threading
import time
from urllib.parse import parse_qs, quote

from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response

ENV = 'MOVIECREW_ACCESS_CODE'
HEADER = 'x-moviecrew-access'
COOKIE = 'moviecrew_access'
MIN_LENGTH = 8
COOKIE_DAYS = 30
# Wrong codes allowed, from everyone together, before sign-in pauses. Behind
# a tunnel every visitor has the same address, so the count is not per visitor.
MAX_FAILURES, FAILURE_WINDOW_S = 8, 300

OPEN_PATHS = ('/login', '/manifest.webmanifest', '/sw.js')
OPEN_PREFIXES = ('/app/',)

_failures: list[float] = []
_lock = threading.Lock()
router = APIRouter()


def access_code() -> str:
    return os.environ.get(ENV, '').strip()


def _digest(code: str) -> str:
    return hmac.new(code.encode(), b'moviecrew-access-cookie-v1', hashlib.sha256).hexdigest()


def _same(a: str, b: str) -> bool:
    return hmac.compare_digest(a.encode(), b.encode())


def allowed(code: str, cookie: str = '', header: str = '') -> bool:
    """Whether a request carrying this cookie or header may use the studio."""
    return bool(code) and ((bool(cookie) and _same(cookie, _digest(code))) or (bool(header) and _same(header, code)))


def _cookies(raw: str) -> dict[str, str]:
    pairs = (part.strip().partition('=') for part in raw.split(';'))
    return {name: value for name, _, value in pairs if name}


class AccessGate:
    """ASGI middleware: with a code set, lets through only requests that carry it."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        code = access_code()
        if scope['type'] not in ('http', 'websocket') or not code:
            return await self.app(scope, receive, send)
        path = scope.get('path', '')
        headers = {name.decode('latin-1'): value.decode('latin-1') for name, value in scope.get('headers', [])}
        if path in OPEN_PATHS or path.startswith(OPEN_PREFIXES) or allowed(
                code, _cookies(headers.get('cookie', '')).get(COOKIE, ''), headers.get(HEADER, '')):
            return await self.app(scope, receive, send)
        if scope['type'] == 'websocket':
            await receive()
            return await send({'type': 'websocket.close', 'code': 4401})
        if scope.get('method') == 'GET' and 'text/html' in headers.get('accept', ''):
            query = scope.get('query_string', b'').decode('latin-1')
            target = path + ('?' + query if query else '')
            response: Response = RedirectResponse('/login?next=' + quote(target, safe=''), status_code=303)
        else:
            response = JSONResponse({'error': 'This studio needs its access code. Open it in a browser and sign in.'}, status_code=401)
        await response(scope, receive, send)


def _next(target: str) -> str:
    """Only ever send someone back to a page of this studio."""
    return target if target.startswith('/') and not target.startswith(('//', '/\\')) and '\n' not in target and '\r' not in target else '/'


def _paused() -> bool:
    now = time.monotonic()
    with _lock:
        _failures[:] = [at for at in _failures if now - at < FAILURE_WINDOW_S]
        return len(_failures) >= MAX_FAILURES


def _page(target: str, message: str = '', status: int = 200) -> HTMLResponse:
    note = f'<p class="error" role="alert">{html.escape(message)}</p>' if message else ''
    return HTMLResponse(_LOGIN.replace('{{next}}', html.escape(target, quote=True)).replace('{{note}}', note),
                        status_code=status, headers={'Cache-Control': 'no-store'})


@router.get('/login')
def login_page(next: str = '/'):
    if not access_code():
        return RedirectResponse('/', status_code=303)
    return _page(_next(next))


@router.post('/login')
async def login(request: Request):
    code = access_code()
    if not code:
        return RedirectResponse('/', status_code=303)
    form = parse_qs((await request.body())[:4096].decode('utf-8', 'replace'))
    target = _next((form.get('next') or ['/'])[0])
    if _paused():
        return _page(target, 'Too many wrong codes. Wait a few minutes, then try again.', 429)
    if not _same((form.get('code') or [''])[0].strip(), code):
        with _lock:
            _failures.append(time.monotonic())
        return _page(target, 'That code is not right.', 401)
    response = RedirectResponse(target, status_code=303)
    response.set_cookie(COOKIE, _digest(code), max_age=COOKIE_DAYS * 86400, httponly=True, samesite='lax',
                        secure=request.url.scheme == 'https', path='/')
    return response


_LOGIN = '''<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#fbf6ee">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/app/apple-touch-icon.png">
<title>Sign in · MovieCrew</title>
<style>
  :root { --stage: #fbf6ee; --panel: #fff; --ink: #17191d; --accent: #f27656; --muted: #5d5a55; --lip: #b3261e; }
  @media (prefers-color-scheme: dark) { :root { --stage: #0b0b0d; --panel: #17191d; --ink: #f6f1e8; --muted: #b3aea6; --lip: #ff8a80; } }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; background: var(--stage); color: var(--ink); font: 17px/1.5 system-ui, sans-serif; }
  main { width: 100%; max-width: 23rem; padding: 24px 16px; text-align: center; }
  img { width: 88px; height: 88px; border-radius: 20px; }
  h1 { font-size: 24px; margin: 14px 0 4px; }
  p { margin: 0 0 18px; color: var(--muted); }
  .error { color: var(--lip); font-weight: 600; }
  label { display: block; text-align: left; font-weight: 600; margin-bottom: 6px; }
  input { width: 100%; font: inherit; padding: 12px 14px; min-height: 50px; border: 2px solid var(--ink); border-radius: 14px; background: var(--panel); color: var(--ink); }
  button { width: 100%; margin-top: 14px; font: inherit; font-weight: 700; min-height: 52px; border: 2px solid var(--ink); border-radius: 999px; background: var(--accent); color: #17191d; box-shadow: 0 3px 0 var(--ink); cursor: pointer; }
  input:focus-visible, button:focus-visible { outline: 3px solid var(--accent); outline-offset: 3px; }
</style>
</head>
<body>
<main>
  <img src="/app/icon-192.png" alt="">
  <h1>MovieCrew</h1>
  <p>Enter this studio’s access code to open it.</p>
  {{note}}
  <form method="post" action="/login">
    <input type="hidden" name="next" value="{{next}}">
    <label for="code">Access code</label>
    <input id="code" name="code" type="password" autocomplete="current-password" required autofocus>
    <button type="submit">Open the studio</button>
  </form>
</main>
</body>
</html>
'''
