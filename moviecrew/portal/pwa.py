"""What makes the studio installable as an app on a phone or computer.

    /manifest.webmanifest   the app's name, colours and icons
    /sw.js                  the service worker (served from the root so it covers every page)
    /app/<file>             its icons, the page shown when the studio is unreachable, and pwa.js

None of these files holds anything private, so `access.py` lets them through
without the access code: a phone has to be able to read them to install the
app before anyone has signed in.
"""

from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

APP_DIR = Path(__file__).parent / 'static' / 'app'
MEDIA_TYPES = {'.png': 'image/png', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8'}
# The worker and the manifest must never be served stale: a phone keeps
# whatever it was last given.
_FRESH = {'Cache-Control': 'no-cache'}

router = APIRouter()


@router.get('/manifest.webmanifest')
def manifest():
    return FileResponse(APP_DIR / 'manifest.webmanifest', media_type='application/manifest+json', headers=_FRESH)


@router.get('/sw.js')
def service_worker():
    return FileResponse(APP_DIR / 'sw.js', media_type=MEDIA_TYPES['.js'], headers={**_FRESH, 'Service-Worker-Allowed': '/'})


@router.get('/app/{name}')
def app_file(name: str):
    path = APP_DIR / name
    if '/' in name or name.startswith('.') or path.suffix not in MEDIA_TYPES or not path.is_file():
        raise HTTPException(404, 'Not found')
    return FileResponse(path, media_type=MEDIA_TYPES[path.suffix], headers=_FRESH)
