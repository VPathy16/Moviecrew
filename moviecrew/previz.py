"""Render a `CameraBlocking` as a previz clip, with Blender in the background.

Standard library only. This module finds Blender, writes the blocking into a
JSON job file, runs ``moviecrew/previz_scene.py`` inside Blender on it and
moves the finished MP4 into place. The scene script builds a ground, a
stand-in figure whose front, back, left and right are unmistakable, and the
keyed camera; see its docstring.

The boundary is deliberate: the command line holds only the Blender
executable, the scene script and the path of a job file this module created.
Everything else travels as validated numbers inside that file, so nothing a
caller says (a shot id, a request field) can reach Blender's argument list.
"""

from __future__ import annotations

import glob as _glob
import json
import logging
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any, Callable, Optional

from .blocking import CameraBlocking

log = logging.getLogger(__name__)

BLENDER_ENV = "MOVIECREW_BLENDER"
SCENE_SCRIPT = Path(__file__).with_name("previz_scene.py")
JOB_VERSION = 1

DEFAULT_TIMEOUT_S = 300
MIN_SIZE, MAX_SIZE = 16, 3840
MAX_FPS = 120
MAX_FRAMES = 120 * 60
# Characters of Blender's output kept in the log when a render fails.
LOG_TAIL_CHARS = 4000

_MACOS_LOCATIONS = (
    "/Applications/Blender.app/Contents/MacOS/Blender",
    "~/Applications/Blender.app/Contents/MacOS/Blender",
)
_WINDOWS_PATTERNS = (
    r"C:\Program Files\Blender Foundation\Blender*\blender.exe",
    r"C:\Program Files (x86)\Blender Foundation\Blender*\blender.exe",
)
_LINUX_LOCATIONS = (
    "/usr/bin/blender",
    "/usr/local/bin/blender",
    "/snap/bin/blender",
    "/var/lib/flatpak/exports/bin/org.blender.Blender",
)
_LINUX_PATTERNS = ("/opt/blender*/blender", "~/blender*/blender")


class PrevizError(RuntimeError):
    """A previz could not be rendered. The message is meant for a person."""


def _is_executable(path: str) -> bool:
    return os.path.isfile(path) and os.access(path, os.X_OK)


def _version_key(path: str) -> list[Any]:
    """Sort 'Blender 4.10' after 'Blender 4.9': compare digit runs as numbers."""
    return [int(part) if part.isdigit() else part for part in re.split(r"(\d+)", path)]


def find_blender(
    *,
    env: Optional[dict[str, str]] = None,
    which: Callable[[str], Optional[str]] = shutil.which,
    platform: str = sys.platform,
    is_executable: Callable[[str], bool] = _is_executable,
    glob: Callable[[str], list[str]] = _glob.glob,
    expanduser: Callable[[str], str] = os.path.expanduser,
) -> Optional[str]:
    """The Blender executable to use, or None when there is none.

    In order: the ``MOVIECREW_BLENDER`` environment variable; ``blender`` on
    PATH; the standard install locations for this platform (for globbed
    Windows/Linux locations, the highest version). An explicit
    ``MOVIECREW_BLENDER`` that is not an executable gives None rather than
    silently falling back to some other Blender. The keyword arguments are
    seams for tests.
    """
    env = os.environ if env is None else env
    explicit = (env.get(BLENDER_ENV) or "").strip()
    if explicit:
        path = expanduser(explicit)
        if is_executable(path):
            return path
        log.warning("%s=%r is not an executable; previz is unavailable", BLENDER_ENV, explicit)
        return None

    on_path = which("blender")
    if on_path:
        return on_path

    if platform == "darwin":
        fixed, patterns = _MACOS_LOCATIONS, ()
    elif platform.startswith("win"):
        fixed, patterns = (), _WINDOWS_PATTERNS
    else:
        fixed, patterns = _LINUX_LOCATIONS, _LINUX_PATTERNS

    for location in fixed:
        path = expanduser(location)
        if is_executable(path):
            return path
    for pattern in patterns:
        for path in sorted(glob(expanduser(pattern)), key=_version_key, reverse=True):
            if is_executable(path):
                return path
    return None


def _whole(name: str, value: Any, low: int, high: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"{name} must be a whole number, not {value!r}")
    if not low <= value <= high:
        raise ValueError(f"{name} must be between {low} and {high}, not {value}")
    return value


def _finite(name: str, value: Any) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a number, not {value!r}")
    if not math.isfinite(value):
        raise ValueError(f"{name} must be finite, not {value!r}")
    return float(value)


def previz_job(
    blocking: CameraBlocking, width: int, height: int, *, output_path: str = ""
) -> dict[str, Any]:
    """The JSON-ready job `previz_scene.py` renders.

    Every value is checked here: whole numbers within bounds for the size,
    rate and frames (H.264 needs even dimensions), finite numbers for the
    camera. Raises ValueError otherwise.
    """
    width = _whole("width", width, MIN_SIZE, MAX_SIZE)
    height = _whole("height", height, MIN_SIZE, MAX_SIZE)
    if width % 2 or height % 2:
        raise ValueError(f"width and height must be even for H.264, not {width}x{height}")
    fps = _whole("fps", blocking.fps, 1, MAX_FPS)
    frame_start = _whole("frame_start", blocking.frame_start, 0, 1_000_000)
    frame_end = _whole("frame_end", blocking.frame_end, frame_start, frame_start + MAX_FRAMES - 1)
    if not blocking.keyframes:
        raise ValueError("a blocking needs at least one keyframe")

    keyframes = []
    for index, keyframe in enumerate(blocking.keyframes):
        label = f"keyframe {index}"
        location = tuple(keyframe.location)
        rotation = tuple(keyframe.rotation_euler)
        if len(location) != 3 or len(rotation) != 3:
            raise ValueError(f"{label} needs three location and three rotation values")
        lens = _finite(f"{label} focal length", keyframe.focal_length_mm)
        if lens <= 0:
            raise ValueError(f"{label} focal length must be positive")
        keyframes.append(
            {
                "frame": _whole(f"{label} frame", keyframe.frame, frame_start, frame_end),
                "location": [_finite(f"{label} location", v) for v in location],
                "rotation_euler": [_finite(f"{label} rotation", v) for v in rotation],
                "focal_length_mm": lens,
            }
        )

    return {
        "version": JOB_VERSION,
        "width": width,
        "height": height,
        "fps": fps,
        "frame_start": frame_start,
        "frame_end": frame_end,
        "keyframes": keyframes,
        "output_path": str(output_path),
    }


def blender_command(blender: str, job_path: str) -> list[str]:
    """Blender's argument list: no user data, only our script and job file."""
    return [
        blender,
        "--background",
        "--factory-startup",
        "--python-exit-code",
        "1",
        "--python",
        str(SCENE_SCRIPT),
        "--",
        str(job_path),
    ]


def _tail(text: Any) -> str:
    if isinstance(text, bytes):
        text = text.decode("utf-8", "replace")
    return (text or "")[-LOG_TAIL_CHARS:]


def render_previz(
    blocking: CameraBlocking,
    out_path: os.PathLike[str] | str,
    *,
    width: int,
    height: int,
    blender: Optional[str] = None,
    timeout: float = DEFAULT_TIMEOUT_S,
    runner: Callable[..., Any] = subprocess.run,
) -> Path:
    """Render `blocking` to an H.264 MP4 at `out_path`; returns the path.

    The job file and Blender's output live in a private temporary directory
    next to `out_path`, and the finished file is renamed into place, so
    `out_path` either does not exist or is a complete clip. Raises
    PrevizError (with a message for a person) when Blender is missing, runs
    past `timeout` seconds, or fails; Blender's own output goes to the log.
    `runner` is a seam for tests (it is called like ``subprocess.run``).
    """
    blender = blender or find_blender()
    if not blender:
        raise PrevizError(
            f"Blender is not installed. Install Blender, or set {BLENDER_ENV} "
            "to the Blender executable, to render previz."
        )
    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix=".previz-", dir=out_path.parent) as work:
        rendered = Path(work) / "previz.mp4"
        job_path = Path(work) / "job.json"
        job = previz_job(blocking, width, height, output_path=str(rendered))
        job_path.write_text(json.dumps(job), encoding="utf-8")
        command = blender_command(blender, str(job_path))
        try:
            result = runner(
                command,
                capture_output=True,
                text=True,
                timeout=timeout,
                stdin=subprocess.DEVNULL,
            )
        except subprocess.TimeoutExpired as exc:
            log.error("previz render timed out after %ss: %s", timeout, _tail(exc.stdout) + _tail(exc.stderr))
            raise PrevizError(
                f"The previz render took longer than {timeout:g} seconds and was stopped."
            ) from exc
        except OSError as exc:
            log.error("could not start Blender at %s: %s", blender, exc)
            raise PrevizError(
                f"Blender could not be started. Check the installation, or set {BLENDER_ENV}."
            ) from exc

        if result.returncode != 0 or not rendered.is_file() or not rendered.stat().st_size:
            log.error(
                "previz render failed (exit %s): %s",
                result.returncode,
                _tail(result.stdout) + _tail(result.stderr),
            )
            raise PrevizError("Blender could not render this previz.")
        os.replace(rendered, out_path)
    return out_path
