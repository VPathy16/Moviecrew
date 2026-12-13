"""Build dist/MovieCrew.app, the double-clickable macOS app.

    .venv/bin/python -m pip install -e ".[desktop,desktop-build]"
    .venv/bin/python scripts/build_desktop_app.py

PyInstaller copies Python, the moviecrew package and its dependencies into
the app, so it keeps working when this checkout or its venv moves. The
portal's static files and `previz_scene.py` (which Blender runs as a
script) go in as real files next to the modules that look for them.
ffmpeg, ffprobe and Blender are not bundled: the app finds them on the
machine (see moviecrew/desktop.py).

The app is ad-hoc signed, not signed with a developer certificate, and
runs only on the processor architecture of the Python that built it.
"""
from __future__ import annotations

import importlib.util
import platform
import plistlib
import shutil
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
WORK = REPO / 'build' / 'desktop'
DIST = REPO / 'dist'
APP = DIST / 'MovieCrew.app'
BUNDLE_ID = 'local.moviecrew.desktop'

# The MovieCrew mark (moviecrew/portal/static/moviecrew-mark.svg): three
# strokes on a 64-unit square, y pointing down.
MARK = [
    [(9, 23), (27, 30), (27, 53), (9, 46), (9, 23)],
    [(27, 24), (27, 10), (45, 17), (45, 40), (35, 36)],
    [(45, 27), (55, 22), (55, 46), (43, 52)],
]
BACKGROUND = (0x17, 0x19, 0x1D)
CORAL = (0xF2, 0x76, 0x56)

ENTRY = '''import sys
from moviecrew.desktop import main
sys.exit(main())
'''


def fail(message: str) -> None:
    print(f'error: {message}', file=sys.stderr)
    sys.exit(1)


def draw_icon_png(path: Path, size: int) -> None:
    """The mark in coral on a charcoal rounded square, drawn with AppKit."""
    import AppKit

    def colour(rgb):
        return AppKit.NSColor.colorWithSRGBRed_green_blue_alpha_(*(c / 255 for c in rgb), 1.0)

    rep = AppKit.NSBitmapImageRep.alloc().initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bytesPerRow_bitsPerPixel_(
        None, size, size, 8, 4, True, False, AppKit.NSDeviceRGBColorSpace, 0, 0)
    AppKit.NSGraphicsContext.saveGraphicsState()
    AppKit.NSGraphicsContext.setCurrentContext_(AppKit.NSGraphicsContext.graphicsContextWithBitmapImageRep_(rep))
    inset = size * 0.1  # macOS icons leave a margin around the tile
    tile = AppKit.NSMakeRect(inset, inset, size - 2 * inset, size - 2 * inset)
    colour(BACKGROUND).setFill()
    AppKit.NSBezierPath.bezierPathWithRoundedRect_xRadius_yRadius_(tile, size * 0.18, size * 0.18).fill()
    scale = (size - 2 * inset) * 0.78 / 64
    origin = inset + (size - 2 * inset - 64 * scale) / 2
    colour(CORAL).setStroke()
    for stroke in MARK:
        line = AppKit.NSBezierPath.bezierPath()
        line.setLineWidth_(6 * scale)
        line.setLineCapStyle_(AppKit.NSLineCapStyleRound)
        line.setLineJoinStyle_(AppKit.NSLineJoinStyleRound)
        for index, (x, y) in enumerate(stroke):
            point = AppKit.NSMakePoint(origin + x * scale, origin + (64 - y) * scale)
            line.moveToPoint_(point) if index == 0 else line.lineToPoint_(point)
        line.stroke()
    AppKit.NSGraphicsContext.restoreGraphicsState()
    path.write_bytes(bytes(rep.representationUsingType_properties_(AppKit.NSBitmapImageFileTypePNG, {})))


def make_icon() -> Path | None:
    """An .icns built from the mark, or None if this machine cannot make one."""
    iconset = WORK / 'MovieCrew.iconset'
    shutil.rmtree(iconset, ignore_errors=True)
    iconset.mkdir(parents=True)
    try:
        for points in (16, 32, 128, 256, 512):
            draw_icon_png(iconset / f'icon_{points}x{points}.png', points)
            draw_icon_png(iconset / f'icon_{points}x{points}@2x.png', points * 2)
        icns = WORK / 'MovieCrew.icns'
        subprocess.run(['iconutil', '-c', 'icns', str(iconset), '-o', str(icns)], check=True)
        return icns
    except (ImportError, OSError, subprocess.CalledProcessError) as exc:
        print(f'warning: building without an icon ({exc})', file=sys.stderr)
        return None


def pyinstaller_args(entry: Path, icon: Path | None) -> list[str]:
    package = REPO / 'moviecrew'
    args = [
        '--noconfirm', '--clean', '--windowed',
        '--name', 'MovieCrew',
        '--osx-bundle-identifier', BUNDLE_ID,
        '--distpath', str(DIST), '--workpath', str(WORK / 'work'), '--specpath', str(WORK),
        '--paths', str(REPO),
        # Read from disk at run time, relative to the module that uses them.
        '--add-data', f'{package / "portal" / "static"}:moviecrew/portal/static',
        '--add-data', f'{package / "previz_scene.py"}:moviecrew',
        # Imported by name at run time rather than by an import statement.
        '--collect-submodules', 'moviecrew',
        '--collect-submodules', 'uvicorn',
        '--exclude-module', 'tkinter',
        '--exclude-module', 'pytest',
    ]
    if icon:
        args += ['--icon', str(icon)]
    return args + [str(entry)]


def minimum_macos(app: Path) -> str:
    """The newest `minos` any bundled binary was built for: the app cannot start on anything older."""
    versions = set()
    for path in app.rglob('*'):
        if path.is_file() and not path.is_symlink() and (path.suffix in ('.so', '.dylib') or path.name in ('Python', 'MovieCrew')):
            out = subprocess.run(['otool', '-l', str(path)], capture_output=True, text=True).stdout
            versions.update(line.split()[1] for line in out.splitlines() if line.strip().startswith('minos'))
    return max(versions, key=lambda v: tuple(int(n) for n in v.split('.')), default='11.0')


def finish_info_plist(app: Path) -> str:
    from importlib.metadata import version
    info_path = app / 'Contents' / 'Info.plist'
    info = plistlib.loads(info_path.read_bytes())
    info['CFBundleShortVersionString'] = version('moviecrew')
    info['LSMinimumSystemVersion'] = minimum_macos(app)
    info_path.write_bytes(plistlib.dumps(info))
    return info['LSMinimumSystemVersion']


def main() -> None:
    if sys.platform != 'darwin':
        fail('this script builds the macOS app; run it on a Mac.')
    for module in ('PyInstaller', 'webview'):  # the app cannot run without pywebview either
        if importlib.util.find_spec(module) is None:
            fail(f'{module} is not installed. Run: python -m pip install -e ".[desktop,desktop-build]"')
    import PyInstaller.__main__
    WORK.mkdir(parents=True, exist_ok=True)
    entry = WORK / 'moviecrew_app.py'
    entry.write_text(ENTRY)
    icon = make_icon()
    PyInstaller.__main__.run(pyinstaller_args(entry, icon))
    minimum = finish_info_plist(APP)
    # Seal the whole bundle with an ad-hoc signature, so macOS sees one consistent app.
    subprocess.run(['codesign', '--force', '--deep', '--sign', '-', str(APP)], check=True)
    subprocess.run(['codesign', '--verify', '--deep', '--strict', str(APP)], check=True)
    print()
    print(f'Built {APP.relative_to(REPO)} ({platform.machine()}, macOS {minimum} or later, ad-hoc signed).')
    print('Open it with:   open dist/MovieCrew.app')
    print('Self-check:     dist/MovieCrew.app/Contents/MacOS/MovieCrew --self-check result.json')


if __name__ == '__main__':
    main()
