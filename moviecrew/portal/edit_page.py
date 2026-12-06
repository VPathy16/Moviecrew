"""The final-edit page: `/edit` and the files it loads from `static/edit/`.

The page is plain ES modules with no build step, so the browser fetches
each module by name. Only files that actually exist directly inside
`static/edit/`, with an extension listed in `MEDIA_TYPES`, are served; the
name is looked up in a listing of that directory, never joined onto a path,
so no request can reach anything else.
"""
from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

router = APIRouter()

EDIT_DIR = Path(__file__).parent / 'static' / 'edit'

MEDIA_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
}

# Modules change together; make the browser revalidate so a reload never
# mixes an old module with a new one.
_HEADERS = {'Cache-Control': 'no-cache'}


def served_files() -> dict[str, Path]:
    """name -> path for every servable file directly inside the edit folder."""
    if not EDIT_DIR.is_dir():
        return {}
    return {path.name: path for path in EDIT_DIR.iterdir()
            if path.is_file() and not path.name.startswith('.') and path.suffix in MEDIA_TYPES}


@router.get('/edit')
def edit_page():
    """The editor. The film is chosen in the page from `?project=<id>`; without one it lists films."""
    return FileResponse(EDIT_DIR / 'index.html', media_type=MEDIA_TYPES['.html'], headers=_HEADERS)


@router.get('/edit/static/{name}')
def edit_static(name: str):
    path = served_files().get(name)
    if path is None:
        raise HTTPException(404, 'Not found')
    return FileResponse(path, media_type=MEDIA_TYPES[path.suffix], headers=_HEADERS)
