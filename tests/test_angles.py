"""Tests for the named camera-angle catalogue."""

from __future__ import annotations

import math
import subprocess
import sys
from pathlib import Path

import pytest

from moviecrew.angles import ANGLES, angle_ids, catalogue, get_angle
from moviecrew.blocking import block_camera, parse_angle

EXPECTED = {
    "front": (0, 0),
    "three_quarter_right": (45, 0),
    "three_quarter_left": (315, 0),
    "profile_right": (90, 0),
    "profile_left": (270, 0),
    "rear_three_quarter_right": (135, 0),
    "rear_three_quarter_left": (225, 0),
    "back": (180, 0),
    "over_the_shoulder_right": (210, 0),
    "over_the_shoulder_left": (150, 0),
    "low": (0, -20),
    "high": (0, 30),
    "top_down": (0, 90),
    "high_three_quarter_right": (45, 30),
    "high_three_quarter_left": (315, 30),
    "low_three_quarter_right": (45, -20),
    "low_three_quarter_left": (315, -20),
}


def test_catalogue_holds_exactly_the_standard_angles():
    assert {a.id: (a.azimuth_deg, a.elevation_deg) for a in ANGLES} == EXPECTED


def test_ids_are_unique_and_every_entry_is_complete():
    assert len(angle_ids()) == len(set(angle_ids()))
    for angle in catalogue():
        assert set(angle) == {"id", "name", "azimuth_deg", "elevation_deg", "description"}
        assert angle["name"] and angle["description"] and "\n" not in angle["description"]
        assert 0 <= angle["azimuth_deg"] < 360 and -90 <= angle["elevation_deg"] <= 90


def test_lookup_by_id():
    assert get_angle("profile_left").azimuth_deg == 270


@pytest.mark.parametrize("bad", ["sideways", "", None, ["front"]])
def test_unknown_id_lists_the_valid_ones(bad):
    with pytest.raises(ValueError) as error:
        get_angle(bad)
    for angle_id in angle_ids():
        assert angle_id in str(error.value)


@pytest.mark.parametrize(
    "angle_id,phrase",
    [
        ("front", "front"),
        ("three_quarter_right", "three-quarter right"),
        ("three_quarter_left", "three-quarter left"),
        ("profile_right", "profile right"),
        ("profile_left", "profile left"),
        ("rear_three_quarter_right", "rear three-quarter right"),
        ("rear_three_quarter_left", "rear three-quarter left"),
        ("back", "from behind"),
        ("over_the_shoulder_right", "over the right shoulder"),
        ("over_the_shoulder_left", "over the left shoulder"),
    ],
)
def test_catalogue_agrees_with_the_prose_reader(angle_id, phrase):
    assert get_angle(angle_id).azimuth_deg == parse_angle(phrase)


def test_every_angle_blocks_a_camera_at_its_numbers():
    for angle in ANGLES:
        blocking = block_camera("static", duration_s=1, azimuth_deg=angle.azimuth_deg,
                                elevation_deg=angle.elevation_deg)
        assert blocking.azimuth_deg == angle.azimuth_deg
        assert math.isclose(blocking.elevation_deg, angle.elevation_deg)


def test_imports_without_blender_or_the_portal():
    """The catalogue, the blocking and the previz runner need neither bpy nor fastapi."""
    code = ("import sys, moviecrew.angles, moviecrew.blocking, moviecrew.previz; "
            "assert not {'bpy', 'fastapi', 'pydantic'} & set(sys.modules)")
    subprocess.run([sys.executable, "-c", code], cwd=Path(__file__).parents[1], check=True)
