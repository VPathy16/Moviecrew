"""The film editor's sequence model: a cut as whole frames on a magnetic storyline.

The editor used to save a cut as a flat list of clips with floating-point
seconds. Seconds cannot say "the frame after this one", so every later
feature (blade cuts, ripple, connected audio, persistent undo) would have to
re-derive frame boundaries from floats and disagree with itself about
rounding. Here time is an integer frame count at the sequence's rational
frame rate; seconds appear only at the edges (`FrameRate.to_frames` coming
in, `FrameRate.to_seconds` going out).

Shape, borrowed from Final Cut:

* The **primary storyline** is an ordered tuple of `Clip`. A clip's position
  is the sum of the lengths before it and is never stored, so the storyline
  is magnetic: gaps cannot exist and every trim ripples by construction.
* A `Clip` is a slot holding one or more `Take`s (an "audition"); exactly
  one is active and decides the clip's length.
* A `Lane` holds `LaneClip`s (music, dialogue, effects, extra video). A lane
  clip is either anchored to a primary clip, and moves with it (a "connected
  clip"), or anchored to the sequence start.

Connected clips follow the picture, not the slot: a head trim that removes
`d` source frames from a clip moves the clips connected to it `d` frames
earlier, so a door slam stays on the door, and a blade cut hands each
connected clip to the half it sits under. Switching takes moves nothing,
because a different take has no frame that corresponds to the old one.

Everything is frozen and every operation returns a new `Sequence`. All
invariants are checked in one place, `Sequence.__post_init__`, and every
operation builds its result through that constructor. So an edit that would
leave the sequence invalid (two clips in one lane overlapping after a
ripple, a connected clip pushed before frame 0) is rejected with a
`SequenceError` naming what conflicts, instead of being silently repaired in
some way the editor did not ask for.

Standard library only: the core package must import without the portal
extra.
"""

from __future__ import annotations

import math
import uuid
from dataclasses import dataclass, field, replace
from fractions import Fraction
from typing import Any, Callable, Mapping, Optional

SEQUENCE_VERSION = 2

# The same values the legacy `CutRequest` accepts, so a legacy cut always
# converts.
ASPECT_RATIOS = ("16:9", "9:16", "1:1")
FITS = ("contain", "cover")
RESOLUTIONS = ("480p", "720p", "1080p", "1440p", "4K")

LANE_KINDS = ("music", "dialogue", "effects", "video")

# How a clip begins: a straight cut; a dissolve from the clip before (that
# clip plays on past its cut, or holds its last frame, under this one's first
# `transition_frames`); or a fade, where the clip before fades to black over
# its last `transition_frames` and this one fades up from black over its
# first. Neither changes any clip's length or position, so the magnetic
# storyline and connected clips are untouched. A transition longer than a
# clip is shortened to fit when the film is played or exported.
TRANSITIONS = ("cut", "dissolve", "fade")
TRANSITION_MAX_FRAMES = 240
SCENE_NAME_MAX = 80
MEDIA_KINDS = ("video", "audio")

# How far past a measured source duration a range may run. The legacy
# `validate_cut` allows 0.05 s because container durations and decoded frame
# counts routinely disagree by a frame; `validate` keeps that allowance but
# applies it in frames (see there).
SOURCE_TOLERANCE_S = Fraction(1, 20)

# Gain limits for clips and lane clips, inclusive. -96 dB is effectively
# silence (the floor of 16-bit audio); +24 dB is far louder than any mix
# needs. The point is that a typo such as 600 dB never reaches a mixer.
GAIN_MIN_DB = -96.0
GAIN_MAX_DB = 24.0


class SequenceError(ValueError):
    """An edit or payload that would break the sequence model.

    A `ValueError` so existing callers that map bad input to HTTP 400 keep
    working; its message is meant to be shown to the person editing.
    """


# --- primitive checks --------------------------------------------------------


def _is_int(value: Any) -> bool:
    # bool is an int subclass; `True` frames is always a bug.
    return isinstance(value, int) and not isinstance(value, bool)


def _check_id(value: Any, what: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise SequenceError(f"{what} must be a non-empty string, got {value!r}")
    return value


def _check_int(value: Any, what: str, minimum: Optional[int] = None) -> int:
    if not _is_int(value):
        raise SequenceError(f"{what} must be a whole number, got {value!r}")
    if minimum is not None and value < minimum:
        raise SequenceError(f"{what} must be at least {minimum}, got {value}")
    return value


def _check_bool(value: Any, what: str) -> bool:
    if not isinstance(value, bool):
        raise SequenceError(f"{what} must be true or false, got {value!r}")
    return value


def _check_gain(value: Any, what: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise SequenceError(f"{what} must be a finite number of decibels, got {value!r}")
    if not GAIN_MIN_DB <= value <= GAIN_MAX_DB:
        raise SequenceError(f"{what} must be between {GAIN_MIN_DB:g} and +{GAIN_MAX_DB:g} dB, got {value!r}")
    return float(value)


def _check_choice(value: Any, choices: tuple[str, ...], what: str) -> str:
    if value not in choices or not isinstance(value, str):
        raise SequenceError(f"{what} must be one of {', '.join(choices)}; got {value!r}")
    return value


def _check_range(source_in: Any, source_out: Any, what: str) -> None:
    _check_int(source_in, f"{what} source_in", 0)
    _check_int(source_out, f"{what} source_out", 0)
    if source_out <= source_in:
        raise SequenceError(
            f"{what}: source_out ({source_out}) must be after source_in ({source_in}); "
            "ranges are half-open [in, out) and hold at least one frame"
        )


def _as_tuple(value: Any, kind: type, what: str) -> tuple:
    if not isinstance(value, (tuple, list)):
        raise SequenceError(f"{what} must be a sequence of {kind.__name__}, got {type(value).__name__}")
    items = tuple(value)
    for item in items:
        if not isinstance(item, kind):
            raise SequenceError(f"{what} must contain only {kind.__name__}, got {type(item).__name__}")
    return items


def _exact_seconds(value: Any) -> Fraction:
    if isinstance(value, bool) or not isinstance(value, (int, float, Fraction)):
        raise SequenceError(f"seconds must be a number, got {value!r}")
    if isinstance(value, float) and not math.isfinite(value):
        raise SequenceError(f"seconds must be finite, got {value!r}")
    return Fraction(value)


# --- value types -------------------------------------------------------------


@dataclass(frozen=True)
class FrameRate:
    """A rational frame rate, `num/den` frames per second.

    Rational because NTSC rates are not finite decimals: 29.97 is really
    30000/1001, and a float approximation drifts a frame every few minutes.
    Stored reduced (48/2 becomes 24/1) so equal rates compare equal.
    """

    num: int = 24
    den: int = 1

    def __post_init__(self) -> None:
        if not (_is_int(self.num) and _is_int(self.den)) or self.num <= 0 or self.den <= 0:
            raise SequenceError(
                "frame rate must be two positive whole numbers num/den "
                f"(e.g. 24/1 or 30000/1001), got {self.num!r}/{self.den!r}"
            )
        divisor = math.gcd(self.num, self.den)
        object.__setattr__(self, "num", self.num // divisor)
        object.__setattr__(self, "den", self.den // divisor)

    @property
    def fps(self) -> Fraction:
        return Fraction(self.num, self.den)

    def to_frames(self, seconds: int | float | Fraction) -> int:
        """Seconds to the nearest frame, computed exactly.

        A float is taken at its exact binary value (no decimal
        reinterpretation). Ties round half up, toward the later frame:
        1/16 s at 24 fps is exactly 1.5 frames and becomes 2. Half-up rather
        than Python's half-to-even because a frame boundary should not
        depend on whether the frame number happens to be even.
        """
        return math.floor(_exact_seconds(seconds) * self.fps + Fraction(1, 2))

    def to_seconds(self, frames: int) -> float:
        """Frames to seconds. Exact until the final, correctly rounded float."""
        _check_int(frames, "frames")
        return float(frames / self.fps)


@dataclass(frozen=True)
class Take:
    """One piece of media that can fill a primary-storyline slot.

    `[source_in, source_out)` is a half-open range of frames in the source,
    at the sequence's frame rate.
    """

    media_id: str
    source_in: int
    source_out: int

    def __post_init__(self) -> None:
        _check_id(self.media_id, "take media_id")
        _check_range(self.source_in, self.source_out, f"take of {self.media_id!r}")

    @property
    def length(self) -> int:
        return self.source_out - self.source_in


@dataclass(frozen=True)
class Clip:
    """One slot on the primary storyline.

    Holds alternative `takes` (Final Cut's "audition"); `active` indexes the
    one that plays and so decides the clip's length. Switching takes
    changes nothing else about the clip: its id, mute, gain and connected
    lane clips stay.
    """

    id: str
    takes: tuple[Take, ...]
    active: int = 0
    mute: bool = False
    gain_db: float = 0.0
    # A scene marker: the name of the scene this clip starts ("" for none).
    scene: str = ""
    transition: str = "cut"
    transition_frames: int = 0
    # The storyboard shot this clip plays ("" when not set): what the story
    # row shows and where an exported subtitle's line comes from.
    story_shot: str = ""

    def __post_init__(self) -> None:
        _check_id(self.id, "clip id")
        takes = _as_tuple(self.takes, Take, f"clip {self.id!r} takes")
        if not takes:
            raise SequenceError(f"clip {self.id!r} needs at least one take")
        object.__setattr__(self, "takes", takes)
        _check_int(self.active, f"clip {self.id!r} active take")
        if not 0 <= self.active < len(takes):
            raise SequenceError(
                f"clip {self.id!r} active take {self.active} does not exist; it has {len(takes)} take(s)"
            )
        _check_bool(self.mute, f"clip {self.id!r} mute")
        object.__setattr__(self, "gain_db", _check_gain(self.gain_db, f"clip {self.id!r} gain_db"))
        if not isinstance(self.scene, str) or len(self.scene) > SCENE_NAME_MAX or self.scene != self.scene.strip():
            raise SequenceError(f"clip {self.id!r} scene must be a trimmed name of at most {SCENE_NAME_MAX} characters")
        if not isinstance(self.story_shot, str) or len(self.story_shot) > 128:
            raise SequenceError(f"clip {self.id!r} story_shot must be a shot id")
        _check_choice(self.transition, TRANSITIONS, f"clip {self.id!r} transition")
        _check_int(self.transition_frames, f"clip {self.id!r} transition_frames", 0)
        if self.transition == "cut" and self.transition_frames:
            raise SequenceError(f"clip {self.id!r} starts with a cut, which has no length")
        if self.transition != "cut" and not 1 <= self.transition_frames <= TRANSITION_MAX_FRAMES:
            raise SequenceError(f"clip {self.id!r} {self.transition} must last 1-{TRANSITION_MAX_FRAMES} frames")

    @property
    def take(self) -> Take:
        return self.takes[self.active]

    @property
    def length(self) -> int:
        return self.take.length


@dataclass(frozen=True)
class LaneClip:
    """A clip in a lane, positioned relative to an anchor.

    `anchor_id` names a primary `Clip` (the lane clip then moves with it,
    Final Cut's "connected clip") or is `None`, meaning the sequence start.
    `offset` counts frames from the anchor's timeline start and may be
    negative, as long as the absolute start stays at or after frame 0 —
    that is checked by `Sequence`, which is the only place that knows where
    the anchor is.
    """

    id: str
    media_id: str
    source_in: int
    source_out: int
    anchor_id: Optional[str] = None
    offset: int = 0
    gain_db: float = 0.0
    fade_in: int = 0
    fade_out: int = 0
    mute: bool = False

    def __post_init__(self) -> None:
        _check_id(self.id, "lane clip id")
        what = f"lane clip {self.id!r}"
        _check_id(self.media_id, f"{what} media_id")
        _check_range(self.source_in, self.source_out, what)
        if self.anchor_id is not None:
            _check_id(self.anchor_id, f"{what} anchor_id")
        _check_int(self.offset, f"{what} offset")
        object.__setattr__(self, "gain_db", _check_gain(self.gain_db, f"{what} gain_db"))
        _check_int(self.fade_in, f"{what} fade_in", 0)
        _check_int(self.fade_out, f"{what} fade_out", 0)
        if self.fade_in + self.fade_out > self.length:
            raise SequenceError(
                f"{what}: fades ({self.fade_in} in + {self.fade_out} out) are longer than "
                f"the clip ({self.length} frames); shorten the fades first"
            )
        _check_bool(self.mute, f"{what} mute")

    @property
    def length(self) -> int:
        return self.source_out - self.source_in


@dataclass(frozen=True)
class Lane:
    """A named track of lane clips of one kind (music, dialogue, ...).

    The order of `clips` carries no meaning; their timeline positions do.
    """

    id: str
    kind: str
    name: str
    clips: tuple[LaneClip, ...] = ()

    def __post_init__(self) -> None:
        _check_id(self.id, "lane id")
        _check_choice(self.kind, LANE_KINDS, f"lane {self.id!r} kind")
        _check_id(self.name, f"lane {self.id!r} name")
        object.__setattr__(self, "clips", _as_tuple(self.clips, LaneClip, f"lane {self.id!r} clips"))


@dataclass(frozen=True)
class Canvas:
    """The output frame: the same choices the legacy `CutRequest` offers."""

    aspect_ratio: str = "16:9"
    fit: str = "contain"
    resolution: str = "720p"

    def __post_init__(self) -> None:
        _check_choice(self.aspect_ratio, ASPECT_RATIOS, "aspect_ratio")
        _check_choice(self.fit, FITS, "fit")
        _check_choice(self.resolution, RESOLUTIONS, "resolution")


def _timeline_starts(primary: tuple[Clip, ...]) -> dict[str, int]:
    starts: dict[str, int] = {}
    position = 0
    for clip in primary:
        starts[clip.id] = position
        position += clip.length
    return starts


def _absolute_start(starts: Mapping[str, int], clip: LaneClip) -> int:
    base = 0 if clip.anchor_id is None else starts[clip.anchor_id]
    return base + clip.offset


@dataclass(frozen=True)
class Sequence:
    """A whole cut: frame rate, canvas, primary storyline and lanes.

    Construction checks every cross-object invariant, and every operation
    in this module returns a freshly constructed `Sequence`, so an invalid
    sequence cannot be produced by editing:

    * primary clip ids are unique; lane ids are unique; lane clip ids are
      unique and distinct from primary clip ids (an id names one thing);
    * every `anchor_id` names a clip on the primary storyline;
    * every lane clip starts at or after frame 0;
    * clips in one lane do not overlap.
    """

    rate: FrameRate = field(default_factory=FrameRate)
    canvas: Canvas = field(default_factory=Canvas)
    primary: tuple[Clip, ...] = ()
    lanes: tuple[Lane, ...] = ()

    def __post_init__(self) -> None:
        if not isinstance(self.rate, FrameRate):
            raise SequenceError(f"rate must be a FrameRate, got {type(self.rate).__name__}")
        if not isinstance(self.canvas, Canvas):
            raise SequenceError(f"canvas must be a Canvas, got {type(self.canvas).__name__}")
        primary = _as_tuple(self.primary, Clip, "primary storyline")
        lanes = _as_tuple(self.lanes, Lane, "lanes")
        object.__setattr__(self, "primary", primary)
        object.__setattr__(self, "lanes", lanes)

        primary_ids: set[str] = set()
        for clip in primary:
            if clip.id in primary_ids:
                raise SequenceError(f"clip id {clip.id!r} appears twice on the primary storyline; each clip needs its own id")
            primary_ids.add(clip.id)
        lane_ids: set[str] = set()
        lane_clip_ids: set[str] = set()
        for lane in lanes:
            if lane.id in lane_ids:
                raise SequenceError(f"lane id {lane.id!r} is used by two lanes; each lane needs its own id")
            lane_ids.add(lane.id)
            for clip in lane.clips:
                if clip.id in lane_clip_ids or clip.id in primary_ids:
                    raise SequenceError(f"clip id {clip.id!r} is used more than once; each clip needs its own id")
                lane_clip_ids.add(clip.id)

        starts = _timeline_starts(primary)
        for lane in lanes:
            spans = []
            for clip in lane.clips:
                if clip.anchor_id is not None and clip.anchor_id not in starts:
                    raise SequenceError(
                        f"lane clip {clip.id!r} is anchored to {clip.anchor_id!r}, "
                        "which is not a clip on the primary storyline"
                    )
                start = _absolute_start(starts, clip)
                if start < 0:
                    raise SequenceError(
                        f"lane clip {clip.id!r} would start at frame {start}, before the sequence "
                        "begins; move it later or anchor it to a later clip"
                    )
                spans.append((start, start + clip.length, clip.id))
            spans.sort()
            for (a_start, a_end, a_id), (b_start, b_end, b_id) in zip(spans, spans[1:]):
                if b_start < a_end:
                    raise SequenceError(
                        f"in lane {lane.name!r}, {a_id!r} (frames {a_start}-{a_end}) and "
                        f"{b_id!r} (frames {b_start}-{b_end}) would overlap; clips in one lane "
                        "cannot overlap, so move or trim one of them first"
                    )

    # --- serialisation ---------------------------------------------------

    def to_dict(self) -> dict:
        """A JSON-safe dict; `Sequence.from_dict` reverses it exactly."""
        return {
            "version": SEQUENCE_VERSION,
            "rate": {"num": self.rate.num, "den": self.rate.den},
            "canvas": {
                "aspect_ratio": self.canvas.aspect_ratio,
                "fit": self.canvas.fit,
                "resolution": self.canvas.resolution,
            },
            "primary": [_clip_to_dict(clip) for clip in self.primary],
            "lanes": [
                {
                    "id": lane.id,
                    "kind": lane.kind,
                    "name": lane.name,
                    "clips": [_lane_clip_to_dict(clip) for clip in lane.clips],
                }
                for lane in self.lanes
            ],
        }

    @classmethod
    def from_dict(cls, data: Any) -> Sequence:
        """Parse `to_dict` output, rejecting anything else with `SequenceError`.

        Strict: every field must be present with the right type, and unknown
        fields are refused, because a silently ignored field in saved edit
        data is lost work nobody notices.
        """
        if isinstance(data, dict) and "version" not in data and "clips" in data:
            raise SequenceError("this looks like a legacy cut (it has 'clips' and no 'version'); load it with from_legacy_cut")
        _fields(data, "sequence", ("version", "rate", "canvas", "primary", "lanes"))
        if data["version"] != SEQUENCE_VERSION or not _is_int(data["version"]):
            raise SequenceError(f"sequence version {data['version']!r} is not supported; expected {SEQUENCE_VERSION}")
        rate = _rate_from_dict(data["rate"], "rate")
        canvas = _canvas_from_dict(data["canvas"], "canvas")
        primary = [_clip_from_dict(item, f"primary[{i}]") for i, item in enumerate(_list(data["primary"], "primary"))]
        lanes = [_lane_from_dict(item, f"lanes[{i}]") for i, item in enumerate(_list(data["lanes"], "lanes"))]
        return cls(rate=rate, canvas=canvas, primary=tuple(primary), lanes=tuple(lanes))


def _clip_to_dict(clip: Clip) -> dict:
    return {
        "id": clip.id,
        "takes": [_take_to_dict(take) for take in clip.takes],
        "active": clip.active,
        "mute": clip.mute,
        "gain_db": clip.gain_db,
        "scene": clip.scene,
        "transition": clip.transition,
        "transition_frames": clip.transition_frames,
        "story_shot": clip.story_shot,
    }


def _take_to_dict(take: Take) -> dict:
    return {"media_id": take.media_id, "source_in": take.source_in, "source_out": take.source_out}


def _lane_clip_to_dict(clip: LaneClip) -> dict:
    return {
        "id": clip.id,
        "media_id": clip.media_id,
        "source_in": clip.source_in,
        "source_out": clip.source_out,
        "anchor_id": clip.anchor_id,
        "offset": clip.offset,
        "gain_db": clip.gain_db,
        "fade_in": clip.fade_in,
        "fade_out": clip.fade_out,
        "mute": clip.mute,
    }


# --- parsing (shared by from_dict and apply) ----------------------------------


def _fields(value: Any, path: str, keys: tuple[str, ...], optional: tuple[str, ...] = ()) -> dict:
    """`value` as a dict with exactly `keys`, plus any of `optional` (fields
    added later, so that sequences and commands saved before them still load)."""
    if not isinstance(value, dict):
        raise SequenceError(f"{path} must be an object, got {type(value).__name__}")
    missing = [key for key in keys if key not in value]
    if missing:
        raise SequenceError(f"{path} is missing {', '.join(missing)}")
    extra = sorted(repr(key) for key in value if key not in keys and key not in optional)
    if extra:
        raise SequenceError(f"{path} has unexpected field(s) {', '.join(extra)}; expected exactly {', '.join(keys)}")
    return value


def _list(value: Any, path: str) -> list:
    if not isinstance(value, list):
        raise SequenceError(f"{path} must be a list, got {type(value).__name__}")
    return value


def _build(path: str, make: Callable[[], Any]) -> Any:
    """Run a constructor, prefixing its error with where in the input it was."""
    try:
        return make()
    except SequenceError as exc:
        raise SequenceError(f"{path}: {exc}") from None


def _p_id(value: Any, path: str) -> str:
    return _check_id(value, path)


def _p_optional_id(value: Any, path: str) -> Optional[str]:
    return None if value is None else _check_id(value, path)


def _p_int(value: Any, path: str) -> int:
    return _check_int(value, path)


def _p_bool(value: Any, path: str) -> bool:
    return _check_bool(value, path)


def _p_gain(value: Any, path: str) -> float:
    return _check_gain(value, path)


def _p_str(value: Any, path: str) -> str:
    if not isinstance(value, str):
        raise SequenceError(f"{path} must be a string, got {value!r}")
    return value


def _rate_from_dict(value: Any, path: str) -> FrameRate:
    data = _fields(value, path, ("num", "den"))
    return _build(path, lambda: FrameRate(data["num"], data["den"]))


def _canvas_from_dict(value: Any, path: str) -> Canvas:
    data = _fields(value, path, ("aspect_ratio", "fit", "resolution"))
    return _build(path, lambda: Canvas(data["aspect_ratio"], data["fit"], data["resolution"]))


def _take_from_dict(value: Any, path: str) -> Take:
    data = _fields(value, path, ("media_id", "source_in", "source_out"))
    return _build(path, lambda: Take(
        _p_id(data["media_id"], f"{path}.media_id"),
        _p_int(data["source_in"], f"{path}.source_in"),
        _p_int(data["source_out"], f"{path}.source_out"),
    ))


def _clip_from_dict(value: Any, path: str) -> Clip:
    data = _fields(value, path, ("id", "takes", "active", "mute", "gain_db"), ("scene", "transition", "transition_frames", "story_shot"))
    takes = tuple(_take_from_dict(item, f"{path}.takes[{i}]") for i, item in enumerate(_list(data["takes"], f"{path}.takes")))
    return _build(path, lambda: Clip(
        _p_id(data["id"], f"{path}.id"),
        takes,
        _p_int(data["active"], f"{path}.active"),
        _p_bool(data["mute"], f"{path}.mute"),
        _p_gain(data["gain_db"], f"{path}.gain_db"),
        _p_str(data.get("scene", ""), f"{path}.scene"),
        _p_str(data.get("transition", "cut"), f"{path}.transition"),
        _p_int(data.get("transition_frames", 0), f"{path}.transition_frames"),
        _p_str(data.get("story_shot", ""), f"{path}.story_shot"),
    ))


_LANE_CLIP_FIELDS = ("id", "media_id", "source_in", "source_out", "anchor_id", "offset",
                     "gain_db", "fade_in", "fade_out", "mute")


def _lane_clip_from_dict(value: Any, path: str) -> LaneClip:
    data = _fields(value, path, _LANE_CLIP_FIELDS)
    return _build(path, lambda: LaneClip(
        id=_p_id(data["id"], f"{path}.id"),
        media_id=_p_id(data["media_id"], f"{path}.media_id"),
        source_in=_p_int(data["source_in"], f"{path}.source_in"),
        source_out=_p_int(data["source_out"], f"{path}.source_out"),
        anchor_id=_p_optional_id(data["anchor_id"], f"{path}.anchor_id"),
        offset=_p_int(data["offset"], f"{path}.offset"),
        gain_db=_p_gain(data["gain_db"], f"{path}.gain_db"),
        fade_in=_p_int(data["fade_in"], f"{path}.fade_in"),
        fade_out=_p_int(data["fade_out"], f"{path}.fade_out"),
        mute=_p_bool(data["mute"], f"{path}.mute"),
    ))


def _lane_from_dict(value: Any, path: str) -> Lane:
    data = _fields(value, path, ("id", "kind", "name", "clips"))
    clips = tuple(_lane_clip_from_dict(item, f"{path}.clips[{i}]") for i, item in enumerate(_list(data["clips"], f"{path}.clips")))
    return _build(path, lambda: Lane(data["id"], data["kind"], data["name"], clips))


# --- queries -----------------------------------------------------------------


def duration(sequence: Sequence) -> int:
    """Length of the film in frames: the end of the primary storyline.

    Lane clips running past it are not counted. The picture defines the
    film, as in Final Cut; a music bed that outlasts the last shot is cut
    off at the end rather than extending the film with black.
    """
    return sum(clip.length for clip in sequence.primary)


def _primary_index(sequence: Sequence, clip_id: str) -> int:
    for index, clip in enumerate(sequence.primary):
        if clip.id == clip_id:
            return index
    raise SequenceError(f"there is no clip {clip_id!r} on the primary storyline")


def clip_start(sequence: Sequence, clip_id: str) -> int:
    """Timeline frame where a primary clip begins."""
    _primary_index(sequence, clip_id)
    return _timeline_starts(sequence.primary)[clip_id]


def clip_at(sequence: Sequence, frame: int) -> Optional[tuple[Clip, int]]:
    """The primary clip showing at a timeline frame, and the source frame shown.

    `None` when the frame lies outside `[0, duration)`.
    """
    _check_int(frame, "frame")
    if frame < 0:
        return None
    position = 0
    for clip in sequence.primary:
        if frame < position + clip.length:
            return clip, clip.take.source_in + (frame - position)
        position += clip.length
    return None


def _find_lane_clip(sequence: Sequence, lane_clip_id: str) -> tuple[int, int]:
    for lane_index, lane in enumerate(sequence.lanes):
        for clip_index, clip in enumerate(lane.clips):
            if clip.id == lane_clip_id:
                return lane_index, clip_index
    raise SequenceError(f"there is no lane clip {lane_clip_id!r}")


def lane_clip_start(sequence: Sequence, lane_clip_id: str) -> int:
    """Timeline frame where a lane clip begins (its anchor's start plus offset)."""
    lane_index, clip_index = _find_lane_clip(sequence, lane_clip_id)
    clip = sequence.lanes[lane_index].clips[clip_index]
    return _absolute_start(_timeline_starts(sequence.primary), clip)


# --- primary storyline operations --------------------------------------------


def _replace_clip(sequence: Sequence, clip_id: str, clip: Clip) -> Sequence:
    index = _primary_index(sequence, clip_id)
    primary = sequence.primary[:index] + (clip,) + sequence.primary[index + 1:]
    return replace(sequence, primary=primary)


def insert_clip(sequence: Sequence, index: int, clip: Clip) -> Sequence:
    """Insert `clip` so it ends up at `index` (0 to len, inclusive).

    Everything after it ripples later, connected lane clips with it.
    """
    if not isinstance(clip, Clip):
        raise SequenceError(f"insert_clip needs a Clip, got {type(clip).__name__}")
    _check_int(index, "insert index")
    if not 0 <= index <= len(sequence.primary):
        raise SequenceError(f"insert index {index} is outside 0..{len(sequence.primary)}")
    primary = sequence.primary[:index] + (clip,) + sequence.primary[index:]
    return replace(sequence, primary=primary)


def remove_clip(sequence: Sequence, clip_id: str) -> Sequence:
    """Remove a primary clip; later clips ripple earlier.

    Lane clips anchored to the removed clip are kept, re-anchored to the
    sequence start at the absolute frame they had before the removal: losing
    someone's music because they deleted a shot is worse than leaving it
    where it was. Lane clips anchored to later clips ripple with them, so
    if that makes two clips in one lane overlap the removal is refused.
    """
    index = _primary_index(sequence, clip_id)
    starts = _timeline_starts(sequence.primary)
    lanes = tuple(
        replace(lane, clips=tuple(
            replace(clip, anchor_id=None, offset=_absolute_start(starts, clip)) if clip.anchor_id == clip_id else clip
            for clip in lane.clips
        ))
        for lane in sequence.lanes
    )
    primary = sequence.primary[:index] + sequence.primary[index + 1:]
    return replace(sequence, primary=primary, lanes=lanes)


def move_clip(sequence: Sequence, clip_id: str, index: int) -> Sequence:
    """Move a primary clip so it ends up at `index` in the resulting storyline."""
    current = _primary_index(sequence, clip_id)
    _check_int(index, "move index")
    if not 0 <= index < len(sequence.primary):
        raise SequenceError(f"move index {index} is outside 0..{len(sequence.primary) - 1}")
    clip = sequence.primary[current]
    rest = sequence.primary[:current] + sequence.primary[current + 1:]
    return replace(sequence, primary=rest[:index] + (clip,) + rest[index:])


def _connected_ids(sequence: Sequence, clip_id: str) -> list[str]:
    return [c.id for lane in sequence.lanes for c in lane.clips if c.anchor_id == clip_id]


def _remap_connected(sequence: Sequence, clip_id: str, change: Callable[[LaneClip], LaneClip]) -> tuple[Lane, ...]:
    """Lanes with `change` applied to every lane clip anchored to `clip_id`."""
    return tuple(
        replace(lane, clips=tuple(change(c) if c.anchor_id == clip_id else c for c in lane.clips))
        for lane in sequence.lanes
    )


def trim_clip(sequence: Sequence, clip_id: str, source_in: int, source_out: int) -> Sequence:
    """Set the active take's source range. The rest of the storyline ripples.

    Connected clips stay in sync with the picture: when `source_in` moves by
    `d` frames (new minus old), every lane clip anchored to this clip has
    its offset reduced by `d`, so it stays under the same source frame. A
    tail trim moves none of them. Lane clips anchored to later clips move by
    the change in length. If that pushes a connected clip before frame 0
    or into a neighbour in its lane, the trim is refused and the message
    names the connected clip that moved.
    """
    index = _primary_index(sequence, clip_id)
    clip = sequence.primary[index]
    take = replace(clip.take, source_in=source_in, source_out=source_out)
    takes = clip.takes[:clip.active] + (take,) + clip.takes[clip.active + 1:]
    primary = sequence.primary[:index] + (replace(clip, takes=takes),) + sequence.primary[index + 1:]
    shift = take.source_in - clip.take.source_in
    moved = _connected_ids(sequence, clip_id) if shift else []
    lanes = _remap_connected(sequence, clip_id, lambda c: replace(c, offset=c.offset - shift)) if moved else sequence.lanes
    try:
        return replace(sequence, primary=primary, lanes=lanes)
    except SequenceError as exc:
        if not moved:
            raise
        names = ", ".join(repr(name) for name in moved)
        direction = "earlier" if shift > 0 else "later"
        raise SequenceError(
            f"cannot trim {clip_id!r}: the head trim moves its connected clip(s) {names} "
            f"{abs(shift)} frame(s) {direction} to stay in sync with the picture, and then {exc}"
        ) from None


def split_clip(sequence: Sequence, clip_id: str, frame: int, new_id: Optional[str] = None) -> Sequence:
    """Blade a primary clip at a timeline frame strictly inside it.

    The first half keeps the original id (so jobs and connected clips that
    refer to it still find it); the second half gets `new_id`, a fresh uuid
    by default. Both halves keep mute and gain.

    Auditions: both halves keep only the active take. The other takes are
    different media with no frame that corresponds to the cut point, so
    there is no honest way to split them; the editor can add takes to either
    half again afterwards.

    Connected clips go with the half they sit under, so that moving or
    deleting the second half takes its own sound with it: a lane clip
    anchored to the split clip whose offset is at or past the cut is
    re-anchored to the second half, offset reduced by the first half's
    length. Clips starting before the cut (negative offsets included) stay
    on the first half. Nothing moves in time.
    """
    index = _primary_index(sequence, clip_id)
    clip = sequence.primary[index]
    _check_int(frame, "split frame")
    start = _timeline_starts(sequence.primary)[clip_id]
    end = start + clip.length
    if not start < frame < end:
        raise SequenceError(
            f"cannot split {clip_id!r} at frame {frame}: it spans frames {start}-{end}, "
            "and a cut must leave at least one frame on each side"
        )
    take = clip.take
    first_length = frame - start
    cut = take.source_in + first_length
    second_id = uuid.uuid4().hex if new_id is None else new_id
    first = replace(clip, takes=(replace(take, source_out=cut),), active=0)
    second = Clip(
        id=second_id,
        takes=(replace(take, source_in=cut),),
        active=0,
        mute=clip.mute,
        gain_db=clip.gain_db,
    )
    primary = sequence.primary[:index] + (first, second) + sequence.primary[index + 1:]
    lanes = _remap_connected(sequence, clip_id, lambda c: (
        replace(c, anchor_id=second_id, offset=c.offset - first_length) if c.offset >= first_length else c))
    return replace(sequence, primary=primary, lanes=lanes)


def add_take(sequence: Sequence, clip_id: str, take: Take) -> Sequence:
    """Append an alternative take to a clip. The active take does not change."""
    if not isinstance(take, Take):
        raise SequenceError(f"add_take needs a Take, got {type(take).__name__}")
    clip = sequence.primary[_primary_index(sequence, clip_id)]
    return _replace_clip(sequence, clip_id, replace(clip, takes=clip.takes + (take,)))


def select_take(sequence: Sequence, clip_id: str, index: int) -> Sequence:
    """Make another take active. Its length ripples the storyline."""
    clip = sequence.primary[_primary_index(sequence, clip_id)]
    return _replace_clip(sequence, clip_id, replace(clip, active=index))


def remove_take(sequence: Sequence, clip_id: str, index: int) -> Sequence:
    """Remove one take from a clip; the last remaining take cannot go.

    `active` keeps pointing at the same take when another one is removed.
    If the active take itself is removed, the take that slides into its
    slot becomes active (or the one before it, if it was the last).
    """
    clip = sequence.primary[_primary_index(sequence, clip_id)]
    _check_int(index, "take index")
    if not 0 <= index < len(clip.takes):
        raise SequenceError(f"clip {clip_id!r} has no take {index}; it has {len(clip.takes)} take(s)")
    if len(clip.takes) == 1:
        raise SequenceError(f"clip {clip_id!r} has only one take; remove the clip instead")
    takes = clip.takes[:index] + clip.takes[index + 1:]
    if index < clip.active:
        active = clip.active - 1
    elif index == clip.active:
        active = min(index, len(takes) - 1)
    else:
        active = clip.active
    return _replace_clip(sequence, clip_id, replace(clip, takes=takes, active=active))


def set_clip_mute(sequence: Sequence, clip_id: str, mute: bool) -> Sequence:
    clip = sequence.primary[_primary_index(sequence, clip_id)]
    return _replace_clip(sequence, clip_id, replace(clip, mute=mute))


def set_clip_gain(sequence: Sequence, clip_id: str, gain_db: float) -> Sequence:
    clip = sequence.primary[_primary_index(sequence, clip_id)]
    return _replace_clip(sequence, clip_id, replace(clip, gain_db=gain_db))


def set_clip_scene(sequence: Sequence, clip_id: str, scene: str) -> Sequence:
    """Name the scene that starts at this clip, or clear the marker with ""."""
    index = _primary_index(sequence, clip_id)
    return _replace_clip(sequence, clip_id, replace(sequence.primary[index], scene=scene.strip()))


def set_clip_story_shot(sequence: Sequence, clip_id: str, shot_id: str) -> Sequence:
    """Say which storyboard shot this clip plays, or "" for none."""
    index = _primary_index(sequence, clip_id)
    return _replace_clip(sequence, clip_id, replace(sequence.primary[index], story_shot=shot_id))


def set_clip_transition(sequence: Sequence, clip_id: str, transition: str, frames: int) -> Sequence:
    """How this clip begins: "cut" (frames 0), "dissolve" or "fade" (1+ frames)."""
    index = _primary_index(sequence, clip_id)
    return _replace_clip(sequence, clip_id, replace(sequence.primary[index], transition=transition, transition_frames=frames))


def transition_spans(sequence: Sequence) -> list[dict]:
    """Per primary clip, the frames its transitions actually use, fitted to the clips.

    `fade_in`/`fade_out` are frames of fading from/to black at the clip's
    head/tail; `dissolve` is the frames at its head where the clip before
    shows through. A dissolve on the first clip has nothing to come from, so
    it fades up from black instead. Both the player and the export use this.
    """
    primary = sequence.primary
    spans = [{"fade_in": 0, "fade_out": 0, "dissolve": 0} for _ in primary]
    for index, clip in enumerate(primary):
        if clip.transition == "cut":
            continue
        frames = min(clip.transition_frames, clip.length)
        if clip.transition == "dissolve" and index > 0:
            spans[index]["dissolve"] = frames
        else:
            spans[index]["fade_in"] = frames
            if clip.transition == "fade" and index > 0:
                spans[index - 1]["fade_out"] = min(clip.transition_frames, primary[index - 1].length)
    return spans


def set_canvas(sequence: Sequence, aspect_ratio: str, fit: str, resolution: str) -> Sequence:
    """Change the output frame. Not in the edit list, but the editor sets it."""
    return replace(sequence, canvas=Canvas(aspect_ratio, fit, resolution))


# --- lane operations ---------------------------------------------------------


def _lane_index(sequence: Sequence, lane_id: str) -> int:
    for index, lane in enumerate(sequence.lanes):
        if lane.id == lane_id:
            return index
    raise SequenceError(f"there is no lane {lane_id!r}")


def _replace_lane(sequence: Sequence, index: int, lane: Lane) -> Sequence:
    return replace(sequence, lanes=sequence.lanes[:index] + (lane,) + sequence.lanes[index + 1:])


def _update_lane_clip(sequence: Sequence, lane_clip_id: str, **changes: Any) -> Sequence:
    lane_index, clip_index = _find_lane_clip(sequence, lane_clip_id)
    lane = sequence.lanes[lane_index]
    clip = replace(lane.clips[clip_index], **changes)
    clips = lane.clips[:clip_index] + (clip,) + lane.clips[clip_index + 1:]
    return _replace_lane(sequence, lane_index, replace(lane, clips=clips))


def add_lane(sequence: Sequence, lane: Lane) -> Sequence:
    """Append a lane (usually empty; a full one restores a removed lane)."""
    if not isinstance(lane, Lane):
        raise SequenceError(f"add_lane needs a Lane, got {type(lane).__name__}")
    return replace(sequence, lanes=sequence.lanes + (lane,))


def remove_lane(sequence: Sequence, lane_id: str) -> Sequence:
    """Remove a lane and everything in it."""
    index = _lane_index(sequence, lane_id)
    return replace(sequence, lanes=sequence.lanes[:index] + sequence.lanes[index + 1:])


def rename_lane(sequence: Sequence, lane_id: str, name: str) -> Sequence:
    index = _lane_index(sequence, lane_id)
    return _replace_lane(sequence, index, replace(sequence.lanes[index], name=name))


def add_lane_clip(sequence: Sequence, lane_id: str, clip: LaneClip) -> Sequence:
    """Add a clip to a lane. Refused if it overlaps a clip already there."""
    if not isinstance(clip, LaneClip):
        raise SequenceError(f"add_lane_clip needs a LaneClip, got {type(clip).__name__}")
    index = _lane_index(sequence, lane_id)
    lane = sequence.lanes[index]
    return _replace_lane(sequence, index, replace(lane, clips=lane.clips + (clip,)))


def move_lane_clip(sequence: Sequence, lane_clip_id: str, anchor_id: Optional[str], offset: int) -> Sequence:
    """Re-position a lane clip: a new anchor (or `None`) and offset, both given.

    To keep one of them, pass its current value.
    """
    return _update_lane_clip(sequence, lane_clip_id, anchor_id=anchor_id, offset=offset)


def relane_lane_clip(sequence: Sequence, lane_clip_id: str, lane_id: str) -> Sequence:
    """Move a lane clip to another lane, keeping its anchor, offset and the rest.

    Lets the editor resolve a collision by bumping a clip to a free lane.
    Refused if it would overlap a clip in the target lane. Moving it to the
    lane it is already in changes nothing.
    """
    lane_index, clip_index = _find_lane_clip(sequence, lane_clip_id)
    target = _lane_index(sequence, lane_id)
    if target == lane_index:
        return sequence
    source = sequence.lanes[lane_index]
    clip = source.clips[clip_index]
    lanes = list(sequence.lanes)
    lanes[lane_index] = replace(source, clips=source.clips[:clip_index] + source.clips[clip_index + 1:])
    lanes[target] = replace(lanes[target], clips=lanes[target].clips + (clip,))
    return replace(sequence, lanes=tuple(lanes))


def reorder_lane(sequence: Sequence, lane_id: str, index: int) -> Sequence:
    """Move a lane so it ends up at `index` in the resulting lane order."""
    current = _lane_index(sequence, lane_id)
    _check_int(index, "lane index")
    if not 0 <= index < len(sequence.lanes):
        raise SequenceError(f"lane index {index} is outside 0..{len(sequence.lanes) - 1}")
    lane = sequence.lanes[current]
    rest = sequence.lanes[:current] + sequence.lanes[current + 1:]
    return replace(sequence, lanes=rest[:index] + (lane,) + rest[index:])


def trim_lane_clip(sequence: Sequence, lane_clip_id: str, source_in: int, source_out: int) -> Sequence:
    """Set a lane clip's source range; its timeline start stays where it is.

    Refused if the existing fades no longer fit; shorten them first. That is
    stricter than silently shortening a fade someone set on purpose.
    """
    return _update_lane_clip(sequence, lane_clip_id, source_in=source_in, source_out=source_out)


def remove_lane_clip(sequence: Sequence, lane_clip_id: str) -> Sequence:
    lane_index, clip_index = _find_lane_clip(sequence, lane_clip_id)
    lane = sequence.lanes[lane_index]
    clips = lane.clips[:clip_index] + lane.clips[clip_index + 1:]
    return _replace_lane(sequence, lane_index, replace(lane, clips=clips))


def set_lane_clip_gain(sequence: Sequence, lane_clip_id: str, gain_db: float) -> Sequence:
    return _update_lane_clip(sequence, lane_clip_id, gain_db=gain_db)


def set_lane_clip_fades(sequence: Sequence, lane_clip_id: str, fade_in: int, fade_out: int) -> Sequence:
    return _update_lane_clip(sequence, lane_clip_id, fade_in=fade_in, fade_out=fade_out)


def set_lane_clip_mute(sequence: Sequence, lane_clip_id: str, mute: bool) -> Sequence:
    return _update_lane_clip(sequence, lane_clip_id, mute=mute)


# --- commands ----------------------------------------------------------------

_Parser = Callable[[Any, str], Any]

# op -> (field parsers, function). The function is called with the parsed
# fields as keyword arguments, so each field name here is a parameter name of
# the function. Creating operations take the new object whole, ids included,
# so replaying a stored command always produces the same sequence.
_COMMANDS: dict[str, tuple[dict[str, _Parser], Callable[..., Sequence]]] = {
    "insert_clip": ({"index": _p_int, "clip": _clip_from_dict}, insert_clip),
    "remove_clip": ({"clip_id": _p_id}, remove_clip),
    "move_clip": ({"clip_id": _p_id, "index": _p_int}, move_clip),
    "trim_clip": ({"clip_id": _p_id, "source_in": _p_int, "source_out": _p_int}, trim_clip),
    "split_clip": ({"clip_id": _p_id, "frame": _p_int, "new_id": _p_id}, split_clip),
    "add_take": ({"clip_id": _p_id, "take": _take_from_dict}, add_take),
    "select_take": ({"clip_id": _p_id, "index": _p_int}, select_take),
    "remove_take": ({"clip_id": _p_id, "index": _p_int}, remove_take),
    "set_clip_mute": ({"clip_id": _p_id, "mute": _p_bool}, set_clip_mute),
    "set_clip_gain": ({"clip_id": _p_id, "gain_db": _p_gain}, set_clip_gain),
    "set_canvas": ({"aspect_ratio": _p_str, "fit": _p_str, "resolution": _p_str}, set_canvas),
    "set_clip_scene": ({"clip_id": _p_id, "scene": _p_str}, set_clip_scene),
    "set_clip_story_shot": ({"clip_id": _p_id, "shot_id": _p_str}, set_clip_story_shot),
    "set_clip_transition": ({"clip_id": _p_id, "transition": _p_str, "frames": _p_int}, set_clip_transition),
    "add_lane": ({"lane": _lane_from_dict}, add_lane),
    "remove_lane": ({"lane_id": _p_id}, remove_lane),
    "rename_lane": ({"lane_id": _p_id, "name": _p_str}, rename_lane),
    "add_lane_clip": ({"lane_id": _p_id, "clip": _lane_clip_from_dict}, add_lane_clip),
    "move_lane_clip": ({"lane_clip_id": _p_id, "anchor_id": _p_optional_id, "offset": _p_int}, move_lane_clip),
    "trim_lane_clip": ({"lane_clip_id": _p_id, "source_in": _p_int, "source_out": _p_int}, trim_lane_clip),
    "remove_lane_clip": ({"lane_clip_id": _p_id}, remove_lane_clip),
    "set_lane_clip_gain": ({"lane_clip_id": _p_id, "gain_db": _p_gain}, set_lane_clip_gain),
    "set_lane_clip_fades": ({"lane_clip_id": _p_id, "fade_in": _p_int, "fade_out": _p_int}, set_lane_clip_fades),
    "set_lane_clip_mute": ({"lane_clip_id": _p_id, "mute": _p_bool}, set_lane_clip_mute),
    "relane_lane_clip": ({"lane_clip_id": _p_id, "lane_id": _p_id}, relane_lane_clip),
    "reorder_lane": ({"lane_id": _p_id, "index": _p_int}, reorder_lane),
}

COMMAND_OPS = tuple(_COMMANDS)


def apply(sequence: Sequence, command: Any) -> Sequence:
    """Apply one JSON-safe command, e.g. `{"op": "remove_clip", "clip_id": "a"}`.

    The command must carry exactly the fields its op takes, each of the
    right type; anything else raises `SequenceError`. Dispatch goes through
    an explicit table, never a name lookup on untrusted input.
    """
    if not isinstance(sequence, Sequence):
        raise SequenceError(f"apply needs a Sequence, got {type(sequence).__name__}")
    if not isinstance(command, dict):
        raise SequenceError(f"a command must be an object, got {type(command).__name__}")
    op = command.get("op")
    if not isinstance(op, str) or op not in _COMMANDS:
        raise SequenceError(f"unknown op {op!r}; expected one of {', '.join(COMMAND_OPS)}")
    parsers, function = _COMMANDS[op]
    _fields(command, op, ("op",) + tuple(parsers))
    arguments = {name: parse(command[name], f"{op}.{name}") for name, parse in parsers.items()}
    return _build(op, lambda: function(sequence, **arguments))


# --- validation against media ------------------------------------------------


@dataclass(frozen=True)
class MediaInfo:
    """What the sequence needs to know about a source file: its measured
    duration and whether it is video (picture, possibly with sound) or audio."""

    duration_s: float
    kind: str

    def __post_init__(self) -> None:
        if isinstance(self.duration_s, bool) or not isinstance(self.duration_s, (int, float)) \
                or not math.isfinite(self.duration_s) or self.duration_s < 0:
            raise SequenceError(f"media duration_s must be a finite, non-negative number, got {self.duration_s!r}")
        _check_choice(self.kind, MEDIA_KINDS, "media kind")


def validate(sequence: Sequence, media: Mapping[str, MediaInfo]) -> list[str]:
    """Problems that need the media library to see; an empty list means valid.

    A range may run up to `SOURCE_TOLERANCE_S` past the measured duration.
    The limit is that duration plus tolerance converted with the same
    rounding as `FrameRate.to_frames`; since rounding is monotone, any legacy
    clip that passed `validate_cut` still passes here after conversion.
    Every take of an audition is checked, not just the active one, because
    switching to a broken take should not be the moment it is discovered.

    Media kinds: the primary storyline and `video` lanes need video media;
    `music`, `dialogue` and `effects` lanes accept audio or video media (a
    video file's soundtrack is valid audio).
    """
    rate = sequence.rate
    problems: list[str] = []

    def check_range(what: str, media_id: str, source_out: int) -> Optional[MediaInfo]:
        info = media.get(media_id)
        if info is None:
            problems.append(f"{what} uses media {media_id!r}, which is not in the project")
            return None
        limit = rate.to_frames(Fraction(info.duration_s) + SOURCE_TOLERANCE_S)
        if source_out > limit:
            problems.append(
                f"{what} runs to {rate.to_seconds(source_out):.3f}s (frame {source_out}) "
                f"but {media_id!r} is only {info.duration_s:.3f}s long"
            )
        return info

    for clip in sequence.primary:
        for number, take in enumerate(clip.takes, start=1):
            what = f"clip {clip.id!r} take {number}"
            info = check_range(what, take.media_id, take.source_out)
            if info is not None and info.kind != "video":
                problems.append(f"{what} uses {info.kind} media {take.media_id!r}; the primary storyline holds only video")
    for lane in sequence.lanes:
        for clip in lane.clips:
            what = f"lane clip {clip.id!r} in {lane.name!r}"
            info = check_range(what, clip.media_id, clip.source_out)
            # Audio lanes may use a video file's soundtrack; a video lane needs picture.
            if info is not None and lane.kind == "video" and info.kind != "video":
                problems.append(f"{what} uses {info.kind} media {clip.media_id!r}; a video lane holds only video")
    return problems


# --- legacy cuts -------------------------------------------------------------


def _legacy_seconds(value: Any, path: str) -> Fraction:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0:
        raise SequenceError(f"{path} must be a finite, non-negative number of seconds, got {value!r}")
    return Fraction(value)


def from_legacy_cut(payload: Any, rate: FrameRate = FrameRate(24, 1)) -> Sequence:
    """Convert what the portal's `read_cut` returns into a `Sequence`.

    Missing fields take the legacy defaults (`start` 0, `mute` false, `fit`
    contain, `resolution` 720p, `aspect_ratio` 16:9). A clip without an id
    (saved before ids existed) gets `legacy-<index>`: deterministic, so the
    same payload always converts to the same sequence. Fields this
    function does not know are ignored, since old payloads are what they
    are. Each clip becomes a one-take `Clip`; a range that rounds to zero
    frames is widened to one frame.
    """
    if not isinstance(payload, dict):
        raise SequenceError(f"a legacy cut must be an object, got {type(payload).__name__}")
    if "clips" not in payload:
        raise SequenceError("a legacy cut must have a 'clips' list")
    raw_clips = _list(payload["clips"], "clips")
    canvas = _build("cut", lambda: Canvas(
        payload.get("aspect_ratio", "16:9"), payload.get("fit", "contain"), payload.get("resolution", "720p")))
    clips = []
    for index, raw in enumerate(raw_clips):
        path = f"clips[{index}]"
        if not isinstance(raw, dict):
            raise SequenceError(f"{path} must be an object, got {type(raw).__name__}")
        for key in ("video_id", "end"):
            if key not in raw:
                raise SequenceError(f"{path} is missing {key}")
        clip_id = _check_id(raw.get("id", f"legacy-{index}"), f"{path}.id")
        video_id = _check_id(raw["video_id"], f"{path}.video_id")
        start = _legacy_seconds(raw.get("start", 0), f"{path}.start")
        end = _legacy_seconds(raw["end"], f"{path}.end")
        if end <= start:
            raise SequenceError(f"{path} ends at {float(end)}s, which is not after its start at {float(start)}s")
        mute = _check_bool(raw.get("mute", False), f"{path}.mute")
        source_in = rate.to_frames(start)
        source_out = max(rate.to_frames(end), source_in + 1)
        clips.append(_build(path, lambda: Clip(clip_id, (Take(video_id, source_in, source_out),), mute=mute)))
    return Sequence(rate=rate, canvas=canvas, primary=tuple(clips))


def to_legacy_cut(sequence: Sequence) -> dict:
    """The primary storyline's active takes in the legacy cut shape.

    Lossy by design, for the export path that still reads legacy cuts:
    lanes, inactive takes and clip gain have no legacy representation and
    are dropped, and the frame rate is not recorded (pass the same rate back
    to `from_legacy_cut`).
    """
    rate = sequence.rate
    return {
        "clips": [
            {
                "id": clip.id,
                "video_id": clip.take.media_id,
                "start": rate.to_seconds(clip.take.source_in),
                "end": rate.to_seconds(clip.take.source_out),
                "mute": clip.mute,
            }
            for clip in sequence.primary
        ],
        "aspect_ratio": sequence.canvas.aspect_ratio,
        "fit": sequence.canvas.fit,
        "resolution": sequence.canvas.resolution,
    }
