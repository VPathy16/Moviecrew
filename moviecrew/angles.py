"""A small catalogue of named camera angles, as plain numbers.

Each angle is an azimuth around the subject and an elevation above the
look-at point, in the convention `moviecrew.blocking` documents: azimuth 0 in
front of the subject, increasing as the camera moves to its own right (so
"right" angles put the camera on the right of frame as seen from the front,
looking at the subject's left side), 180 behind; elevation 0 level with the
look-at point, 90 straight down, negative below. Over-the-shoulder angles name
the subject's shoulder the camera looks past from behind.

Standard library only, so the portal, the CLI and tests can all read it.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any


@dataclass(frozen=True)
class CameraAngle:
    id: str
    name: str
    azimuth_deg: float
    elevation_deg: float
    description: str

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


# How far above or below the look-at point the tilted angles sit.
_HIGH_DEG = 30.0
_LOW_DEG = -20.0

ANGLES: tuple[CameraAngle, ...] = (
    CameraAngle("front", "Front", 0.0, 0.0,
                "Square on to the subject at eye level."),
    CameraAngle("three_quarter_right", "Three-quarter right", 45.0, 0.0,
                "Camera front-right of the subject; both eyes visible, face turned screen-left."),
    CameraAngle("three_quarter_left", "Three-quarter left", 315.0, 0.0,
                "Camera front-left of the subject; both eyes visible, face turned screen-right."),
    CameraAngle("profile_right", "Profile right", 90.0, 0.0,
                "Camera on the subject's left side; one cheek, subject faces screen-left."),
    CameraAngle("profile_left", "Profile left", 270.0, 0.0,
                "Camera on the subject's right side; one cheek, subject faces screen-right."),
    CameraAngle("rear_three_quarter_right", "Rear three-quarter right", 135.0, 0.0,
                "Camera behind and to the subject's left; the face is mostly hidden."),
    CameraAngle("rear_three_quarter_left", "Rear three-quarter left", 225.0, 0.0,
                "Camera behind and to the subject's right; the face is mostly hidden."),
    CameraAngle("back", "Back", 180.0, 0.0,
                "Directly behind the subject, seeing what they see."),
    CameraAngle("over_the_shoulder_right", "Over the shoulder right", 210.0, 0.0,
                "Behind the subject, past their right shoulder."),
    CameraAngle("over_the_shoulder_left", "Over the shoulder left", 150.0, 0.0,
                "Behind the subject, past their left shoulder."),
    CameraAngle("low", "Low angle", 0.0, _LOW_DEG,
                "In front and below eye level, looking up; the subject reads as strong."),
    CameraAngle("high", "High angle", 0.0, _HIGH_DEG,
                "In front and above eye level, looking down; the subject reads as small."),
    CameraAngle("top_down", "Top-down", 0.0, 90.0,
                "Straight down on the subject from above."),
    CameraAngle("high_three_quarter_right", "High three-quarter right", 45.0, _HIGH_DEG,
                "Three-quarter right, raised and looking down."),
    CameraAngle("high_three_quarter_left", "High three-quarter left", 315.0, _HIGH_DEG,
                "Three-quarter left, raised and looking down."),
    CameraAngle("low_three_quarter_right", "Low three-quarter right", 45.0, _LOW_DEG,
                "Three-quarter right, lowered and looking up."),
    CameraAngle("low_three_quarter_left", "Low three-quarter left", 315.0, _LOW_DEG,
                "Three-quarter left, lowered and looking up."),
)

_BY_ID: dict[str, CameraAngle] = {angle.id: angle for angle in ANGLES}


def angle_ids() -> list[str]:
    return [angle.id for angle in ANGLES]


def get_angle(angle_id: str) -> CameraAngle:
    """The angle called `angle_id`; ValueError listing the valid ids otherwise."""
    try:
        return _BY_ID[angle_id]
    except (KeyError, TypeError):
        raise ValueError(
            f"unknown camera angle {angle_id!r}; expected one of: {', '.join(angle_ids())}"
        ) from None


def catalogue() -> list[dict[str, Any]]:
    """Every angle as a plain dict, in catalogue order."""
    return [angle.to_dict() for angle in ANGLES]
