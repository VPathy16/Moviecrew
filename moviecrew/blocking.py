"""Turn a shot's written cinematography into camera keyframes.

The cinematographer agent already emits `camera_move`, `lens` and `framing`
as prose ("slow dolly-in", "24mm", "wide, low angle"). This module reads that
prose and produces a `CameraBlocking` — plain numbers describing where the
camera sits, where it points, and what it does over the shot's duration.

Nothing here imports `bpy`. Blender's add-on applies a CameraBlocking to a
real camera; this module computes it, so the parsing and the geometry stay
testable with no Blender in the loop — the same split `assembly.py` uses to
test its ffmpeg invocation without shelling out.

What it produces is a *starting block*, not a finished shot: a sane camera
that honours what the pipeline wrote, which an operator then adjusts by hand.
`CameraBlocking.notes` records every phrase that wasn't recognised, so the
caller can tell the difference between "blocked as written" and "fell back to
a default" — that gap is exactly where a human (or an LLM) should intervene.

Geometry convention (Blender's): +Z up, camera at rotation (pi/2, 0, 0) looks
along +Y. The subject stands at the origin facing -Y, so its own left hand is
on +X; the camera looks at a point `subject_height_m` above the origin.

Camera angle. Where the camera starts around the subject is an *azimuth* and an
optional *elevation*, both in degrees:

* Azimuth 0 is directly in front of the subject, at (0, -distance, height):
  the position every shot had before angles existed. Increasing azimuth moves
  the camera to its own right, counter-clockwise seen from above (-Y towards
  +X). At 45 ("three-quarter right") it stands front-right of the subject; at
  90 ("profile right") it is on +X, on the right of frame as seen from the
  front, looking back along -X at the subject's left side, so the subject's
  left cheek is the one visible and the subject faces screen-left. 180 is
  directly behind; 270 ("profile left") mirrors 90 and shows the right cheek.
  In general the start is (d·sin a, -d·cos a, height).
* Elevation 0 puts the camera level with the look-at point; 90 is straight
  down on it, negative is below it. With an elevation the camera sits on a
  sphere of the framing's distance around the look-at point. Without one it
  keeps the framing's height (or the default) on a circle of that distance
  around the subject's vertical axis, which is exactly what it did before.

Either way the camera looks at the subject, and the resolved angles of the
starting pose are recorded on the `CameraBlocking`.

Moves are relative to the camera, not to the world: a dolly changes the
distance along the camera's own line to the subject (horizontally on the
circle, through the look-at point on the sphere); a track slides along the
camera's own right; an orbit sweeps from the starting azimuth (orbit left
lowers it, orbit right raises it); a crane rises or sinks from the starting
height; pan and tilt turn the camera about its own heading and pitch. At
azimuth 0 with no elevation every move is bit-for-bit what it always was.
"""

from __future__ import annotations

import math
import numbers
import re
from dataclasses import dataclass, field
from typing import Any, Optional

DEFAULT_LENS_MM = 50.0
DEFAULT_FPS = 24
DEFAULT_SUBJECT_HEIGHT_M = 1.7
DEFAULT_DISTANCE_M = 3.0
DEFAULT_CAMERA_HEIGHT_M = 1.6
DEFAULT_AZIMUTH_DEG = 0.0

# The lowest a camera is placed: the same floor a crane-down stops at.
MIN_CAMERA_HEIGHT_M = 0.1

# Speed words scale how far a move travels within the shot's fixed duration.
SPEED_SCALE: dict[str, float] = {"slow": 0.6, "fast": 1.6, "": 1.0}

# Framing -> how far back the camera sits, in metres.
FRAMING_DISTANCE_M: tuple[tuple[str, float], ...] = (
    ("extreme close-up", 0.6),
    ("extreme closeup", 0.6),
    ("extreme wide", 25.0),
    ("medium close-up", 2.0),
    ("medium closeup", 2.0),
    ("medium wide", 5.0),
    ("establishing", 25.0),
    ("close-up", 1.2),
    ("closeup", 1.2),
    ("medium", 3.0),
    ("wide", 9.0),
)

# Vertical phrasing -> camera height, in metres.
FRAMING_HEIGHT_M: tuple[tuple[str, float], ...] = (
    ("birds eye", 8.0),
    ("bird's eye", 8.0),
    ("overhead", 6.0),
    ("high angle", 3.2),
    ("low angle", 0.6),
    ("ground level", 0.15),
    ("eye level", 1.6),
)

# Move kinds.
MOVE_STATIC = "static"
MOVE_DOLLY_IN = "dolly_in"
MOVE_DOLLY_OUT = "dolly_out"
MOVE_TRACK_LEFT = "track_left"
MOVE_TRACK_RIGHT = "track_right"
MOVE_CRANE_UP = "crane_up"
MOVE_CRANE_DOWN = "crane_down"
MOVE_PAN_LEFT = "pan_left"
MOVE_PAN_RIGHT = "pan_right"
MOVE_TILT_UP = "tilt_up"
MOVE_TILT_DOWN = "tilt_down"
MOVE_ZOOM_IN = "zoom_in"
MOVE_ZOOM_OUT = "zoom_out"
MOVE_ORBIT_LEFT = "orbit_left"
MOVE_ORBIT_RIGHT = "orbit_right"

MOVE_KINDS: tuple[str, ...] = (
    MOVE_STATIC,
    MOVE_DOLLY_IN,
    MOVE_DOLLY_OUT,
    MOVE_TRACK_LEFT,
    MOVE_TRACK_RIGHT,
    MOVE_CRANE_UP,
    MOVE_CRANE_DOWN,
    MOVE_PAN_LEFT,
    MOVE_PAN_RIGHT,
    MOVE_TILT_UP,
    MOVE_TILT_DOWN,
    MOVE_ZOOM_IN,
    MOVE_ZOOM_OUT,
    MOVE_ORBIT_LEFT,
    MOVE_ORBIT_RIGHT,
)

# Ordered longest-first so "dolly-out" never matches the "dolly" of "dolly-in".
_MOVE_PATTERNS: tuple[tuple[str, str], ...] = (
    (r"dolly[\s-]*out", MOVE_DOLLY_OUT),
    (r"dolly[\s-]*in", MOVE_DOLLY_IN),
    (r"pull[\s-]*(out|back|away)", MOVE_DOLLY_OUT),
    (r"push[\s-]*(in|toward)", MOVE_DOLLY_IN),
    (r"zoom[\s-]*out", MOVE_ZOOM_OUT),
    (r"zoom[\s-]*in", MOVE_ZOOM_IN),
    (r"orbit[\s-]*left", MOVE_ORBIT_LEFT),
    (r"orbit[\s-]*right", MOVE_ORBIT_RIGHT),
    (r"(orbit|arc)", MOVE_ORBIT_LEFT),
    (r"crane[\s-]*(up|rise)", MOVE_CRANE_UP),
    (r"crane[\s-]*(down|descend)", MOVE_CRANE_DOWN),
    (r"(boom|jib)[\s-]*up", MOVE_CRANE_UP),
    (r"(boom|jib)[\s-]*down", MOVE_CRANE_DOWN),
    (r"tilt[\s-]*up", MOVE_TILT_UP),
    (r"tilt[\s-]*down", MOVE_TILT_DOWN),
    (r"pan[\s-]*left", MOVE_PAN_LEFT),
    (r"pan[\s-]*right", MOVE_PAN_RIGHT),
    (r"(track|truck|dolly)[\s-]*left", MOVE_TRACK_LEFT),
    (r"(track|truck|dolly)[\s-]*right", MOVE_TRACK_RIGHT),
    (r"(tracking|track|follow)", MOVE_TRACK_RIGHT),
    (r"(static|locked[\s-]*off|still|fixed|handheld)", MOVE_STATIC),
    (r"pan", MOVE_PAN_RIGHT),
    (r"tilt", MOVE_TILT_UP),
)

# Horizontal angle phrasing -> azimuth in degrees (see the module docstring).
# Checked in order, so specific phrases come before the words they contain
# ("rear three-quarter" before "three-quarter", anything with "shoulder"
# before "back"). "Left" and "right" say which way the camera has moved from
# the front, except over-the-shoulder, which names the subject's shoulder the
# camera looks past (from behind, that shoulder is also on that side of
# frame). A side-less "three-quarter" or "profile" is left alone: "three-
# quarter" on its own is as often a shot size as an angle.
_SIDE = r"(left|right)"
_THREE_QUARTER = r"(?:three[\s-]*quarters?|3/4|¾)"
# (pattern, azimuth for "right" or no side, azimuth for "left")
_ANGLE_PATTERNS: tuple[tuple[re.Pattern[str], float, float], ...] = tuple(
    (re.compile(pattern), right, left)
    for pattern, right, left in (
        (
            rf"(?:\b{_SIDE}[\s-]+)?(?:rear|back)[\s-]*{_THREE_QUARTER}"
            rf"(?:[\s-]+(?:view[\s-]+)?{_SIDE}\b)?",
            135.0,
            225.0,
        ),
        (
            rf"\bover[\s-]+(?:the[\s-]+)?(?:{_SIDE}[\s-]+)?shoulder"
            rf"(?:[\s-]+{_SIDE}\b)?|\bots\b(?:[\s-]+{_SIDE}\b)?",
            210.0,
            150.0,
        ),
        (rf"\bprofile[\s-]+{_SIDE}\b|\b{_SIDE}[\s-]+profile\b", 90.0, 270.0),
        (
            rf"{_THREE_QUARTER}[\s-]+(?:view[\s-]+)?{_SIDE}\b"
            rf"|\b{_SIDE}[\s-]+{_THREE_QUARTER}",
            45.0,
            315.0,
        ),
        (r"\bfrom[\s-]+behind\b|\bback\b(?![\s-]*(?:lit|light|ground))", 180.0, 180.0),
        (r"\bfront(?:al)?\b", 0.0, 0.0),
    )
)

_LENS_RE = re.compile(r"(\d+(?:\.\d+)?)\s*mm", re.IGNORECASE)

# How far each move travels at speed 1.0.
_DOLLY_FRACTION = 0.35          # of the starting distance
_TRACK_METRES = 2.0
_CRANE_METRES = 1.8
_PAN_DEGREES = 20.0
_TILT_DEGREES = 12.0
_ZOOM_FACTOR = 0.8              # of the starting focal length
_ORBIT_DEGREES = 30.0

# A look direction this close to vertical has no meaningful heading of its
# own (relative to its vertical component).
_VERTICAL_TOLERANCE = 1e-9

# Moves that re-aim at the subject as the camera travels; everything else
# redirects the lens away from it.
_REFRAMING_MOVES = frozenset(
    {
        MOVE_DOLLY_IN,
        MOVE_DOLLY_OUT,
        MOVE_TRACK_LEFT,
        MOVE_TRACK_RIGHT,
        MOVE_CRANE_UP,
        MOVE_CRANE_DOWN,
        MOVE_ORBIT_LEFT,
        MOVE_ORBIT_RIGHT,
        MOVE_ZOOM_IN,
        MOVE_ZOOM_OUT,
        MOVE_STATIC,
    }
)


@dataclass
class Keyframe:
    """One camera pose, in Blender's own units (metres, radians)."""

    frame: int
    location: tuple[float, float, float]
    rotation_euler: tuple[float, float, float]
    focal_length_mm: float


@dataclass
class CameraBlocking:
    shot_id: str
    keyframes: list[Keyframe]
    frame_start: int
    frame_end: int
    fps: int
    move: str
    focal_length_mm: float
    notes: list[str] = field(default_factory=list)
    # The starting pose's angle around and above the look-at point, in
    # degrees, as placed (see the module docstring). Azimuth is in [0, 360).
    azimuth_deg: float = DEFAULT_AZIMUTH_DEG
    elevation_deg: float = 0.0

    @property
    def frame_count(self) -> int:
        return self.frame_end - self.frame_start + 1

    @property
    def is_animated(self) -> bool:
        """False when every keyframe holds the same pose (a locked-off shot)."""
        if len(self.keyframes) < 2:
            return False
        first = self.keyframes[0]
        return any(
            k.location != first.location
            or k.rotation_euler != first.rotation_euler
            or k.focal_length_mm != first.focal_length_mm
            for k in self.keyframes[1:]
        )


# --- Parsing ----------------------------------------------------------------


def parse_lens_mm(lens: str, notes: Optional[list[str]] = None) -> float:
    """``"24mm"`` -> ``24.0``. Falls back to a 50mm normal lens."""
    match = _LENS_RE.search(lens or "")
    if match:
        return float(match.group(1))
    if notes is not None and (lens or "").strip():
        notes.append(f"lens {lens!r} not understood; used {DEFAULT_LENS_MM:g}mm")
    elif notes is not None:
        notes.append(f"no lens given; used {DEFAULT_LENS_MM:g}mm")
    return DEFAULT_LENS_MM


def _height_phrase(text: str) -> Optional[tuple[str, float]]:
    """The first height phrase in lower-cased `text`, with its height."""
    for phrase, value in FRAMING_HEIGHT_M:
        if phrase in text:
            return phrase, value
    return None


def parse_framing(
    framing: str, notes: Optional[list[str]] = None
) -> tuple[float, float]:
    """``"wide, low angle"`` -> ``(distance_m, camera_height_m)``."""
    text = (framing or "").lower()

    distance = None
    for phrase, value in FRAMING_DISTANCE_M:
        if phrase in text:
            distance = value
            break

    found = _height_phrase(text)
    height = None if found is None else found[1]

    if notes is not None and distance is None:
        notes.append(
            f"framing {framing!r} gave no shot size; used {DEFAULT_DISTANCE_M:g}m"
            if text.strip()
            else f"no framing given; used {DEFAULT_DISTANCE_M:g}m"
        )
    return (
        DEFAULT_DISTANCE_M if distance is None else distance,
        DEFAULT_CAMERA_HEIGHT_M if height is None else height,
    )


def parse_angle(framing: str) -> Optional[float]:
    """``"three-quarter right, medium"`` -> ``45.0``; ``None`` if no angle.

    Reads the horizontal angle phrases listed in `_ANGLE_PATTERNS`. Wording
    that names no angle returns None, which `block_shot` treats exactly as it
    always did: the camera in front of the subject.
    """
    text = (framing or "").lower()
    for pattern, right, left in _ANGLE_PATTERNS:
        match = pattern.search(text)
        if match:
            side = next((group for group in match.groups() if group), "right")
            return left if side == "left" else right
    return None


def parse_move(
    camera_move: str, notes: Optional[list[str]] = None
) -> tuple[str, float]:
    """``"slow dolly-in"`` -> ``("dolly_in", 0.6)``."""
    text = (camera_move or "").lower()

    speed = 1.0
    for word, scale in SPEED_SCALE.items():
        if word and word in text:
            speed = scale
            break

    for pattern, kind in _MOVE_PATTERNS:
        if re.search(pattern, text):
            return kind, speed

    if notes is not None:
        notes.append(
            f"camera move {camera_move!r} not understood; blocked as static"
            if text.strip()
            else "no camera move given; blocked as static"
        )
    return MOVE_STATIC, speed


# --- Geometry ---------------------------------------------------------------


def look_at_rotation(
    camera: tuple[float, float, float],
    target: tuple[float, float, float],
    fallback_yaw: float = 0.0,
) -> tuple[float, float, float]:
    """Euler XYZ aiming a Blender camera at `target`.

    At rotation (pi/2, 0, 0) a Blender camera looks along +Y, so a camera on
    the -Y side of the subject needs no yaw.

    Looking straight down (or up) the heading is undefined: any yaw aims the
    lens at the target, and the one computed from the vanishing horizontal
    offset would just be rounding noise. Then `fallback_yaw` is used, so a
    top-down camera keeps the image orientation its caller chose (block_shot
    passes the azimuth, which is what the yaw tends to as the camera rises).
    """
    dx = target[0] - camera[0]
    dy = target[1] - camera[1]
    dz = target[2] - camera[2]
    horizontal = math.hypot(dx, dy)
    pitch = math.pi / 2 + math.atan2(dz, horizontal)
    if horizontal <= _VERTICAL_TOLERANCE * abs(dz):
        yaw = fallback_yaw
    else:
        yaw = math.atan2(-dx, dy)
    return (pitch, 0.0, yaw)


def _sin_cos_deg(degrees: float) -> tuple[float, float]:
    """(sin, cos) of an angle in degrees, exact at multiples of 90."""
    quarter, rest = divmod(degrees, 90.0)
    if rest == 0.0:
        return ((0.0, 1.0), (1.0, 0.0), (0.0, -1.0), (-1.0, 0.0))[int(quarter) % 4]
    radians = math.radians(degrees)
    return math.sin(radians), math.cos(radians)


def _end_pose(
    kind: str,
    speed: float,
    start: tuple[float, float, float],
    distance: float,
    lens_mm: float,
    azimuth_deg: float = 0.0,
    target: Optional[tuple[float, float, float]] = None,
) -> tuple[tuple[float, float, float], float]:
    """Where the camera and its focal length end up.

    `azimuth_deg` orients the camera-relative moves (dolly, track). With a
    `target`, the camera was placed on a sphere around it, and a dolly runs
    along the line to it; without one, along the ground towards the subject's
    vertical axis.
    """
    x, y, z = start
    sin_a, cos_a = _sin_cos_deg(azimuth_deg)

    if kind in (MOVE_DOLLY_IN, MOVE_DOLLY_OUT):
        step = distance * _DOLLY_FRACTION * speed
        if kind == MOVE_DOLLY_OUT:
            step = -step
        if target is None:
            # Towards the subject's axis along the ground: (-sin a, cos a, 0).
            # At azimuth 0 this is exactly y + step, as it always was.
            return (x - step * sin_a, y + step * cos_a, z), lens_mm
        length = math.dist(target, start)
        ux, uy, uz = ((t - s) / length for t, s in zip(target, start))
        return (x + step * ux, y + step * uy, z + step * uz), lens_mm
    if kind in (MOVE_TRACK_LEFT, MOVE_TRACK_RIGHT):
        # The camera's own right is (cos a, sin a, 0); at azimuth 0, +X.
        step = _TRACK_METRES * speed
        if kind == MOVE_TRACK_LEFT:
            return (x - step * cos_a, y - step * sin_a, z), lens_mm
        return (x + step * cos_a, y + step * sin_a, z), lens_mm
    if kind == MOVE_CRANE_UP:
        return (x, y, z + _CRANE_METRES * speed), lens_mm
    if kind == MOVE_CRANE_DOWN:
        return (x, y, max(MIN_CAMERA_HEIGHT_M, z - _CRANE_METRES * speed)), lens_mm
    if kind == MOVE_ZOOM_IN:
        return start, lens_mm * (1.0 + _ZOOM_FACTOR * speed)
    if kind == MOVE_ZOOM_OUT:
        return start, max(8.0, lens_mm / (1.0 + _ZOOM_FACTOR * speed))
    if kind in (MOVE_ORBIT_LEFT, MOVE_ORBIT_RIGHT):
        angle = math.radians(_orbit_degrees(kind, speed))
        # Rotate the camera around the subject's vertical axis.
        return (
            x * math.cos(angle) - y * math.sin(angle),
            x * math.sin(angle) + y * math.cos(angle),
            z,
        ), lens_mm
    return start, lens_mm


def _orbit_degrees(kind: str, speed: float) -> float:
    """Signed azimuth change of an orbit: left lowers the azimuth."""
    if kind not in (MOVE_ORBIT_LEFT, MOVE_ORBIT_RIGHT):
        return 0.0
    sign = -1.0 if kind == MOVE_ORBIT_LEFT else 1.0
    return _ORBIT_DEGREES * speed * sign


def _rotation_delta(kind: str, speed: float) -> tuple[float, float, float]:
    """Extra rotation for moves that redirect the lens off the subject."""
    if kind == MOVE_PAN_LEFT:
        return (0.0, 0.0, math.radians(_PAN_DEGREES * speed))
    if kind == MOVE_PAN_RIGHT:
        return (0.0, 0.0, -math.radians(_PAN_DEGREES * speed))
    if kind == MOVE_TILT_UP:
        return (math.radians(_TILT_DEGREES * speed), 0.0, 0.0)
    if kind == MOVE_TILT_DOWN:
        return (-math.radians(_TILT_DEGREES * speed), 0.0, 0.0)
    return (0.0, 0.0, 0.0)


def _real(name: str, value: Any, *, positive: bool = False) -> float:
    """`value` as a float if it is a finite real number (not a bool or a
    string), and above zero when `positive`; ValueError naming `name` otherwise."""
    if isinstance(value, bool) or not isinstance(value, numbers.Real):
        raise ValueError(f"{name} must be a number, got {value!r}")
    number = float(value)
    if not math.isfinite(number):
        raise ValueError(f"{name} must be finite, got {value!r}")
    if positive and number <= 0:
        raise ValueError(f"{name} must be greater than zero, got {value!r}")
    return number


# --- Blocking ---------------------------------------------------------------


def block_camera(
    move: str,
    *,
    duration_s: float,
    speed: float = 1.0,
    distance_m: float = DEFAULT_DISTANCE_M,
    height_m: float = DEFAULT_CAMERA_HEIGHT_M,
    lens_mm: float = DEFAULT_LENS_MM,
    azimuth_deg: float = DEFAULT_AZIMUTH_DEG,
    elevation_deg: Optional[float] = None,
    fps: int = DEFAULT_FPS,
    frame_start: int = 1,
    subject_height_m: float = DEFAULT_SUBJECT_HEIGHT_M,
    shot_id: str = "",
    notes: Optional[list[str]] = None,
) -> CameraBlocking:
    """Block a camera from numbers rather than prose.

    `block_shot` parses a shot's writing into these arguments; a caller that
    already has numbers (the portal's previz) calls this directly, so no
    words are involved at all. `height_m` is used only when `elevation_deg`
    is None (see the module docstring). Raises ValueError, naming the
    argument, for an unknown move; for a number argument that is not a
    finite real number (a bool or a string is not one); for a speed,
    distance, lens or duration that is not above zero; or for an elevation
    outside [-90, 90].
    """
    if not isinstance(move, str) or move not in MOVE_KINDS:
        raise ValueError(f"move must be one of {', '.join(MOVE_KINDS)}, got {move!r}")
    speed = _real("speed", speed, positive=True)
    distance = _real("distance_m", distance_m, positive=True)
    height_m = _real("height_m", height_m)
    lens_mm = _real("lens_mm", lens_mm, positive=True)
    duration_s = _real("duration_s", duration_s, positive=True)
    azimuth = _real("azimuth_deg", azimuth_deg) % 360.0
    if elevation_deg is not None:
        elevation_deg = _real("elevation_deg", elevation_deg)
        if not -90.0 <= elevation_deg <= 90.0:
            raise ValueError(f"elevation_deg must be between -90 and 90, got {elevation_deg!r}")
    notes = [] if notes is None else notes

    subject = (0.0, 0.0, subject_height_m)
    sin_a, cos_a = _sin_cos_deg(azimuth)
    elevation = None
    if elevation_deg is None:
        start_pos = (distance * sin_a, -distance * cos_a, height_m)
        target = None
    else:
        elevation = elevation_deg
        sin_e, cos_e = _sin_cos_deg(elevation)
        z = subject[2] + distance * sin_e
        if z < MIN_CAMERA_HEIGHT_M:
            notes.append(
                f"elevation {elevation:g}° at {distance:g}m would put the camera "
                f"below the ground; raised it to {MIN_CAMERA_HEIGHT_M:g}m"
            )
            z = MIN_CAMERA_HEIGHT_M
            elevation = None  # no longer where it was asked to be; measured below
        start_pos = (distance * cos_e * sin_a, -distance * cos_e * cos_a, z)
        target = subject

    end_pos, end_lens = _end_pose(
        move, speed, start_pos, distance, lens_mm, azimuth, target
    )

    yaw = math.radians(azimuth)
    base_rotation = look_at_rotation(start_pos, subject, fallback_yaw=yaw)
    if move in _REFRAMING_MOVES:
        end_yaw = yaw + math.radians(_orbit_degrees(move, speed))
        end_rotation = look_at_rotation(end_pos, subject, fallback_yaw=end_yaw)
    else:
        delta = _rotation_delta(move, speed)
        end_rotation = tuple(base + d for base, d in zip(base_rotation, delta))

    frame_count = max(1, round(duration_s * fps))
    frame_end = frame_start + frame_count - 1

    if elevation is None:
        # Placed by height (or raised off the ground): report the angle it is at.
        horizontal = math.hypot(start_pos[0], start_pos[1])
        elevation = math.degrees(math.atan2(start_pos[2] - subject[2], horizontal))

    return CameraBlocking(
        shot_id=shot_id,
        keyframes=[
            Keyframe(frame_start, start_pos, base_rotation, lens_mm),
            Keyframe(frame_end, end_pos, end_rotation, end_lens),
        ],
        frame_start=frame_start,
        frame_end=frame_end,
        fps=fps,
        move=move,
        focal_length_mm=lens_mm,
        notes=notes,
        azimuth_deg=azimuth,
        elevation_deg=elevation,
    )


def _shot_duration(shot: Any, fps: int) -> float:
    """The shot's duration, with a missing or non-positive one as one frame.

    That is what block_shot has always done with such a shot (a single
    frame), expressed as a duration `block_camera` accepts.
    """
    duration = float(getattr(shot, "duration_s", 0))
    if duration <= 0:
        return 1.0 / fps if fps > 0 else 1.0
    return duration


def block_shot(
    shot: Any,
    *,
    fps: int = DEFAULT_FPS,
    frame_start: int = 1,
    subject_height_m: float = DEFAULT_SUBJECT_HEIGHT_M,
    azimuth_deg: Optional[float] = None,
    elevation_deg: Optional[float] = None,
) -> CameraBlocking:
    """Block `shot`'s camera from its written cinematography.

    `shot` is duck-typed on schema.Shot — it needs `id`, `duration_s`, and the
    `camera_move` / `lens` / `framing` strings. Returns two keyframes (start
    and end pose); a static shot returns two identical ones so the caller can
    key it uniformly without special-casing.

    The camera angle comes from `azimuth_deg` / `elevation_deg` when given,
    otherwise from angle phrases in `framing` ("three-quarter left", "from
    behind", ...), otherwise it is the front. An explicit value overrides the
    prose, and an explicit elevation overrides a height phrase ("low angle");
    `notes` records whichever words were overridden.
    """
    notes: list[str] = []
    lens_mm = parse_lens_mm(getattr(shot, "lens", ""), notes)
    framing = getattr(shot, "framing", "")
    distance, height = parse_framing(framing, notes)
    kind, speed = parse_move(getattr(shot, "camera_move", ""), notes)

    written_azimuth = parse_angle(framing)
    if azimuth_deg is None:
        azimuth = DEFAULT_AZIMUTH_DEG if written_azimuth is None else written_azimuth
    else:
        azimuth = azimuth_deg
        if written_azimuth is not None:
            notes.append(
                f"angle in framing {framing!r} ignored; used azimuth {float(azimuth_deg):g}°"
            )

    if elevation_deg is not None:
        written_height = _height_phrase((framing or "").lower())
        if written_height is not None:
            notes.append(
                f"height {written_height[0]!r} in framing ignored; "
                f"used elevation {float(elevation_deg):g}°"
            )

    return block_camera(
        kind,
        duration_s=_shot_duration(shot, fps),
        speed=speed,
        distance_m=distance,
        height_m=height,
        lens_mm=lens_mm,
        azimuth_deg=azimuth,
        elevation_deg=elevation_deg,
        fps=fps,
        frame_start=frame_start,
        subject_height_m=subject_height_m,
        shot_id=getattr(shot, "id", ""),
        notes=notes,
    )
