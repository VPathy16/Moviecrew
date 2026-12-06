"""Tests for prose-to-camera blocking.

Fully offline and Blender-free: `blocking` computes plain numbers, so the
parsing and the geometry are testable without bpy anywhere in the loop.
"""

from __future__ import annotations

import math

import pytest

from moviecrew.blocking import (
    DEFAULT_DISTANCE_M,
    DEFAULT_FPS,
    DEFAULT_LENS_MM,
    MOVE_CRANE_UP,
    MOVE_DOLLY_IN,
    MOVE_DOLLY_OUT,
    MOVE_ORBIT_LEFT,
    MOVE_PAN_LEFT,
    MOVE_STATIC,
    MOVE_TILT_DOWN,
    MOVE_TILT_UP,
    MOVE_TRACK_RIGHT,
    MOVE_ZOOM_IN,
    MOVE_ZOOM_OUT,
    block_shot,
    look_at_rotation,
    parse_framing,
    parse_lens_mm,
    parse_move,
)
from moviecrew.schema import Shot


def _shot(**overrides) -> Shot:
    defaults = dict(
        id="sc1-sh1",
        scene_id="sc1",
        description="Mara climbs the cliff path.",
        duration_s=8,
        camera_move="static",
        lens="50mm",
        framing="medium",
    )
    defaults.update(overrides)
    return Shot(**defaults)


# ---------------------------------------------------------------------- #
# Lens                                                                    #
# ---------------------------------------------------------------------- #


@pytest.mark.parametrize(
    "text,expected",
    [("24mm", 24.0), ("85 mm", 85.0), ("shot on a 14mm", 14.0), ("35.5mm", 35.5)],
)
def test_parse_lens_reads_focal_length(text, expected):
    assert parse_lens_mm(text) == expected


def test_parse_lens_falls_back_to_normal_lens():
    assert parse_lens_mm("anamorphic something") == DEFAULT_LENS_MM


def test_parse_lens_notes_the_fallback():
    notes: list[str] = []
    parse_lens_mm("wide glass", notes)
    assert notes and "not understood" in notes[0]


def test_parse_lens_notes_when_nothing_was_given():
    notes: list[str] = []
    parse_lens_mm("", notes)
    assert notes and "no lens given" in notes[0]


def test_parse_lens_adds_no_note_when_understood():
    notes: list[str] = []
    parse_lens_mm("24mm", notes)
    assert notes == []


# ---------------------------------------------------------------------- #
# Framing                                                                 #
# ---------------------------------------------------------------------- #


def test_close_up_sits_nearer_than_wide():
    close, _ = parse_framing("close-up")
    wide, _ = parse_framing("wide")
    assert close < wide


def test_extreme_close_up_beats_close_up_despite_sharing_the_word():
    extreme, _ = parse_framing("extreme close-up")
    close, _ = parse_framing("close-up")
    assert extreme < close


def test_extreme_wide_beats_wide_despite_sharing_the_word():
    extreme, _ = parse_framing("extreme wide")
    wide, _ = parse_framing("wide")
    assert extreme > wide


def test_low_angle_drops_the_camera_below_high_angle():
    _, low = parse_framing("wide, low angle")
    _, high = parse_framing("wide, high angle")
    assert low < high


def test_framing_falls_back_to_a_default_distance():
    distance, _ = parse_framing("")
    assert distance == DEFAULT_DISTANCE_M


def test_framing_notes_the_fallback():
    notes: list[str] = []
    parse_framing("askew", notes)
    assert notes and "no shot size" in notes[0]


# ---------------------------------------------------------------------- #
# Move                                                                    #
# ---------------------------------------------------------------------- #


@pytest.mark.parametrize(
    "text,expected",
    [
        ("static", MOVE_STATIC),
        ("locked off", MOVE_STATIC),
        ("slow dolly-in", MOVE_DOLLY_IN),
        ("dolly out", MOVE_DOLLY_OUT),
        ("push in", MOVE_DOLLY_IN),
        ("pull back", MOVE_DOLLY_OUT),
        ("pan left", MOVE_PAN_LEFT),
        ("tilt up", MOVE_TILT_UP),
        ("tilt down", MOVE_TILT_DOWN),
        ("crane up", MOVE_CRANE_UP),
        ("zoom in", MOVE_ZOOM_IN),
        ("zoom out", MOVE_ZOOM_OUT),
        ("orbit left", MOVE_ORBIT_LEFT),
        ("tracking shot", MOVE_TRACK_RIGHT),
    ],
)
def test_parse_move_recognises_common_phrasing(text, expected):
    kind, _ = parse_move(text)
    assert kind == expected


def test_dolly_out_is_not_swallowed_by_dolly_in():
    """Ordered longest-first, so the '-out' variant wins its own match."""
    assert parse_move("slow dolly-out")[0] == MOVE_DOLLY_OUT


def test_speed_words_scale_the_move():
    _, slow = parse_move("slow dolly-in")
    _, normal = parse_move("dolly-in")
    _, fast = parse_move("fast dolly-in")
    assert slow < normal < fast


def test_unknown_move_falls_back_to_static_with_a_note():
    notes: list[str] = []
    kind, _ = parse_move("vertigo rack whip-snap", notes)
    assert kind == MOVE_STATIC
    assert notes and "not understood" in notes[0]


# ---------------------------------------------------------------------- #
# look_at geometry                                                        #
# ---------------------------------------------------------------------- #


def test_camera_on_minus_y_needs_no_yaw():
    pitch, roll, yaw = look_at_rotation((0.0, -5.0, 1.7), (0.0, 0.0, 1.7))
    assert pitch == pytest.approx(math.pi / 2)
    assert roll == 0.0
    assert yaw == pytest.approx(0.0)


def test_camera_above_subject_pitches_down():
    pitch, _, _ = look_at_rotation((0.0, -5.0, 6.0), (0.0, 0.0, 1.7))
    assert pitch < math.pi / 2


def test_camera_below_subject_pitches_up():
    pitch, _, _ = look_at_rotation((0.0, -5.0, 0.3), (0.0, 0.0, 1.7))
    assert pitch > math.pi / 2


def test_camera_off_axis_yaws_a_quarter_turn_each_way():
    """Under yaw t the look direction is (-sin t, cos t): a camera on -X must
    look along +X, which is t = -pi/2, and +X is its mirror."""
    _, _, from_minus_x = look_at_rotation((-5.0, 0.0, 1.7), (0.0, 0.0, 1.7))
    _, _, from_plus_x = look_at_rotation((5.0, 0.0, 1.7), (0.0, 0.0, 1.7))
    assert from_minus_x == pytest.approx(-math.pi / 2)
    assert from_plus_x == pytest.approx(math.pi / 2)


# ---------------------------------------------------------------------- #
# block_shot                                                              #
# ---------------------------------------------------------------------- #


def test_block_shot_spans_the_duration_at_the_given_fps():
    blocking = block_shot(_shot(duration_s=8), fps=24)
    assert blocking.frame_start == 1
    assert blocking.frame_end == 192  # 8s * 24fps
    assert blocking.frame_count == 192


def test_block_shot_defaults_to_24fps():
    assert block_shot(_shot()).fps == DEFAULT_FPS


def test_block_shot_always_returns_two_keyframes():
    """Static shots key twice too, so callers need no special case."""
    assert len(block_shot(_shot(camera_move="static")).keyframes) == 2


def test_static_shot_is_not_animated():
    blocking = block_shot(_shot(camera_move="static"))
    assert not blocking.is_animated


def test_dolly_in_is_animated():
    assert block_shot(_shot(camera_move="slow dolly-in")).is_animated


def test_dolly_in_moves_the_camera_toward_the_subject():
    blocking = block_shot(_shot(camera_move="dolly-in", framing="medium"))
    start, end = blocking.keyframes
    assert abs(end.location[1]) < abs(start.location[1])


def test_dolly_out_moves_the_camera_away():
    blocking = block_shot(_shot(camera_move="dolly-out", framing="medium"))
    start, end = blocking.keyframes
    assert abs(end.location[1]) > abs(start.location[1])


def test_crane_up_raises_the_camera():
    blocking = block_shot(_shot(camera_move="crane up"))
    start, end = blocking.keyframes
    assert end.location[2] > start.location[2]


def test_track_right_slides_the_camera_sideways():
    blocking = block_shot(_shot(camera_move="track right"))
    start, end = blocking.keyframes
    assert end.location[0] > start.location[0]


def test_zoom_changes_focal_length_without_moving_the_camera():
    blocking = block_shot(_shot(camera_move="zoom in", lens="35mm"))
    start, end = blocking.keyframes
    assert end.location == start.location
    assert end.focal_length_mm > start.focal_length_mm


def test_dolly_keeps_focal_length_fixed():
    """A dolly is not a zoom — the lens must not change."""
    blocking = block_shot(_shot(camera_move="dolly-in", lens="35mm"))
    start, end = blocking.keyframes
    assert end.focal_length_mm == start.focal_length_mm == 35.0


def test_reframing_move_keeps_the_subject_centred():
    """A crane re-aims at the subject as it rises."""
    blocking = block_shot(_shot(camera_move="crane up"))
    start, end = blocking.keyframes
    assert end.rotation_euler != start.rotation_euler
    assert end.rotation_euler[0] < start.rotation_euler[0]  # now looking down


def test_pan_redirects_the_lens_without_moving_the_camera():
    blocking = block_shot(_shot(camera_move="pan left"))
    start, end = blocking.keyframes
    assert end.location == start.location
    assert end.rotation_euler[2] != start.rotation_euler[2]


def test_pan_left_and_right_turn_opposite_ways():
    left = block_shot(_shot(camera_move="pan left")).keyframes[1].rotation_euler[2]
    right = block_shot(_shot(camera_move="pan right")).keyframes[1].rotation_euler[2]
    assert left > right


def test_tilt_up_and_down_pitch_opposite_ways():
    up = block_shot(_shot(camera_move="tilt up")).keyframes[1].rotation_euler[0]
    down = block_shot(_shot(camera_move="tilt down")).keyframes[1].rotation_euler[0]
    assert up > down


def test_orbit_swings_the_camera_around_the_subject():
    blocking = block_shot(_shot(camera_move="orbit left", framing="medium"))
    start, end = blocking.keyframes
    assert end.location[0] != start.location[0]
    # Orbiting holds its distance from the subject.
    assert math.hypot(*start.location[:2]) == pytest.approx(
        math.hypot(*end.location[:2])
    )


def test_wide_shot_starts_further_back_than_close_up():
    wide = block_shot(_shot(framing="wide")).keyframes[0].location[1]
    close = block_shot(_shot(framing="close-up")).keyframes[0].location[1]
    assert abs(wide) > abs(close)


def test_lens_carries_onto_the_keyframes():
    blocking = block_shot(_shot(lens="24mm"))
    assert blocking.focal_length_mm == 24.0
    assert blocking.keyframes[0].focal_length_mm == 24.0


def test_notes_stay_empty_when_everything_parsed():
    blocking = block_shot(_shot(camera_move="dolly-in", lens="24mm", framing="wide"))
    assert blocking.notes == []


def test_notes_record_each_unparsed_field():
    """The gap between 'blocked as written' and 'defaulted' is what tells a
    caller where a human — or an LLM — needs to step in."""
    blocking = block_shot(_shot(camera_move="whip-snap", lens="???", framing="???"))
    assert len(blocking.notes) == 3


def test_block_shot_carries_the_shot_id():
    assert block_shot(_shot(id="sc2-sh4", scene_id="sc2")).shot_id == "sc2-sh4"


def test_crane_down_never_puts_the_camera_underground():
    blocking = block_shot(_shot(camera_move="fast crane down", framing="ground level"))
    assert blocking.keyframes[1].location[2] > 0


# ---------------------------------------------------------------------- #
# Camera angle: azimuth and elevation                                     #
# ---------------------------------------------------------------------- #
#
# Convention under test (module docstring): azimuth 0 in front of the
# subject at (0, -d, h); increasing azimuth moves the camera to its own right,
# so 90 is on +X (screen-right from the front, the subject's own left side).
# Elevation is degrees above the look-at point (0, 0, 1.7).

from moviecrew.blocking import (  # noqa: E402
    MOVE_CRANE_DOWN,
    MOVE_KINDS,
    MOVE_ORBIT_RIGHT,
    MOVE_PAN_RIGHT,
    MOVE_TRACK_LEFT,
    CameraBlocking,
    block_camera,
    parse_angle,
)

SUBJECT = (0.0, 0.0, 1.7)


def _forward(rotation):
    """World look direction of a Blender camera at Euler XYZ `rotation`."""
    pitch, roll, yaw = rotation
    assert roll == 0.0
    return (
        -math.sin(pitch) * math.sin(yaw),
        math.sin(pitch) * math.cos(yaw),
        -math.cos(pitch),
    )


def _right(rotation):
    """World direction of the camera's image-right."""
    _, _, yaw = rotation
    return (math.cos(yaw), math.sin(yaw), 0.0)


def _unit(v):
    length = math.sqrt(sum(c * c for c in v))
    return tuple(c / length for c in v)


def _assert_looks_at_subject(keyframe, target=SUBJECT):
    to_subject = _unit(tuple(t - c for t, c in zip(target, keyframe.location)))
    forward = _forward(keyframe.rotation_euler)
    assert forward == pytest.approx(to_subject, abs=1e-9)


# Bit-for-bit pin of every move kind at azimuth 0 with no elevation. These
# values were printed (repr, so exact) from blocking.py *before* angles were
# added, for a 2 s shot at 24 fps, in three framings and three speeds. Keyed
# by (camera_move, framing, lens); each value is
# (move, frame_end, start location, start rotation, start focal,
#  end location, end rotation, end focal).
PINNED = {
    ('static', 'medium', '35mm'): (
        'static', 48,
        (0.0, -3.0, 1.6), (1.6041173226731438, 0.0, -0.0), 35.0,
        (0.0, -3.0, 1.6), (1.6041173226731438, 0.0, -0.0), 35.0),
    ('dolly in', 'medium', '35mm'): (
        'dolly_in', 48,
        (0.0, -3.0, 1.6), (1.6041173226731438, 0.0, -0.0), 35.0,
        (0.0, -1.9500000000000002, 1.6), (1.6220334941983152, 0.0, -0.0), 35.0),
    ('dolly out', 'medium', '35mm'): (
        'dolly_out', 48,
        (0.0, -3.0, 1.6), (1.6041173226731438, 0.0, -0.0), 35.0,
        (0.0, -4.05, 1.6), (1.595482668850496, 0.0, -0.0), 35.0),
    ('track left', 'medium', '35mm'): (
        'track_left', 48,
        (0.0, -3.0, 1.6), (1.6041173226731438, 0.0, -0.0), 35.0,
        (-2.0, -3.0, 1.6), (1.598524228345628, 0.0, -0.5880026035475675), 35.0),
    ('track right', 'medium', '35mm'): (
        'track_right', 48,
        (0.0, -3.0, 1.6), (1.6041173226731438, 0.0, -0.0), 35.0,
        (2.0, -3.0, 1.6), (1.598524228345628, 0.0, 0.5880026035475675), 35.0),
    ('crane up', 'medium', '35mm'): (
        'crane_up', 48,
        (0.0, -3.0, 1.6), (1.6041173226731438, 0.0, -0.0), 35.0,
        (0.0, -3.0, 3.4000000000000004), (1.0552473193359173, 0.0, -0.0), 35.0),
    ('crane down', 'medium', '35mm'): (
        'crane_down', 48,
        (0.0, -3.0, 1.6), (1.6041173226731438, 0.0, -0.0), 35.0,
        (0.0, -3.0, 0.1), (2.060753653048625, 0.0, -0.0), 35.0),
    ('pan left', 'medium', '35mm'): (
        'pan_left', 48,
        (0.0, -3.0, 1.6), (1.6041173226731438, 0.0, -0.0), 35.0,
        (0.0, -3.0, 1.6), (1.6041173226731438, 0.0, 0.3490658503988659), 35.0),
    ('pan right', 'medium', '35mm'): (
        'pan_right', 48,
        (0.0, -3.0, 1.6), (1.6041173226731438, 0.0, -0.0), 35.0,
        (0.0, -3.0, 1.6), (1.6041173226731438, 0.0, -0.3490658503988659), 35.0),
    ('tilt up', 'medium', '35mm'): (
        'tilt_up', 48,
        (0.0, -3.0, 1.6), (1.6041173226731438, 0.0, -0.0), 35.0,
        (0.0, -3.0, 1.6), (1.8135568329124634, 0.0, 0.0), 35.0),
    ('tilt down', 'medium', '35mm'): (
        'tilt_down', 48,
        (0.0, -3.0, 1.6), (1.6041173226731438, 0.0, -0.0), 35.0,
        (0.0, -3.0, 1.6), (1.3946778124338242, 0.0, 0.0), 35.0),
    ('zoom in', 'medium', '35mm'): (
        'zoom_in', 48,
        (0.0, -3.0, 1.6), (1.6041173226731438, 0.0, -0.0), 35.0,
        (0.0, -3.0, 1.6), (1.6041173226731438, 0.0, -0.0), 63.0),
    ('zoom out', 'medium', '35mm'): (
        'zoom_out', 48,
        (0.0, -3.0, 1.6), (1.6041173226731438, 0.0, -0.0), 35.0,
        (0.0, -3.0, 1.6), (1.6041173226731438, 0.0, -0.0), 19.444444444444443),
    ('orbit left', 'medium', '35mm'): (
        'orbit_left', 48,
        (0.0, -3.0, 1.6), (1.6041173226731438, 0.0, -0.0), 35.0,
        (-1.4999999999999998, -2.598076211353316, 1.6), (1.6041173226731438, 0.0, -0.5235987755982988), 35.0),
    ('orbit right', 'medium', '35mm'): (
        'orbit_right', 48,
        (0.0, -3.0, 1.6), (1.6041173226731438, 0.0, -0.0), 35.0,
        (1.4999999999999998, -2.598076211353316, 1.6), (1.6041173226731438, 0.0, 0.5235987755982988), 35.0),
    ('fast static', 'wide, low angle', '85mm'): (
        'static', 48,
        (0.0, -9.0, 0.6), (1.692415350056243, 0.0, -0.0), 85.0,
        (0.0, -9.0, 0.6), (1.692415350056243, 0.0, -0.0), 85.0),
    ('fast dolly in', 'wide, low angle', '85mm'): (
        'dolly_in', 48,
        (0.0, -9.0, 0.6), (1.692415350056243, 0.0, -0.0), 85.0,
        (0.0, -3.96, 0.6), (1.841743177133317, 0.0, -0.0), 85.0),
    ('fast dolly out', 'wide, low angle', '85mm'): (
        'dolly_out', 48,
        (0.0, -9.0, 0.6), (1.692415350056243, 0.0, -0.0), 85.0,
        (0.0, -14.04, 0.6), (1.6489841848778573, 0.0, -0.0), 85.0),
    ('fast track left', 'wide, low angle', '85mm'): (
        'track_left', 48,
        (0.0, -9.0, 0.6), (1.692415350056243, 0.0, -0.0), 85.0,
        (-3.2, -9.0, 0.6), (1.6854508411539253, 0.0, -0.34161549064780716), 85.0),
    ('fast track right', 'wide, low angle', '85mm'): (
        'track_right', 48,
        (0.0, -9.0, 0.6), (1.692415350056243, 0.0, -0.0), 85.0,
        (3.2, -9.0, 0.6), (1.6854508411539253, 0.0, 0.34161549064780716), 85.0),
    ('fast crane up', 'wide, low angle', '85mm'): (
        'crane_up', 48,
        (0.0, -9.0, 0.6), (1.692415350056243, 0.0, -0.0), 85.0,
        (0.0, -9.0, 3.4800000000000004), (1.3755384293580113, 0.0, -0.0), 85.0),
    ('fast crane down', 'wide, low angle', '85mm'): (
        'crane_down', 48,
        (0.0, -9.0, 0.6), (1.692415350056243, 0.0, -0.0), 85.0,
        (0.0, -9.0, 0.1), (1.7467359522474244, 0.0, -0.0), 85.0),
    ('fast pan left', 'wide, low angle', '85mm'): (
        'pan_left', 48,
        (0.0, -9.0, 0.6), (1.692415350056243, 0.0, -0.0), 85.0,
        (0.0, -9.0, 0.6), (1.692415350056243, 0.0, 0.5585053606381855), 85.0),
    ('fast pan right', 'wide, low angle', '85mm'): (
        'pan_right', 48,
        (0.0, -9.0, 0.6), (1.692415350056243, 0.0, -0.0), 85.0,
        (0.0, -9.0, 0.6), (1.692415350056243, 0.0, -0.5585053606381855), 85.0),
    ('fast tilt up', 'wide, low angle', '85mm'): (
        'tilt_up', 48,
        (0.0, -9.0, 0.6), (1.692415350056243, 0.0, -0.0), 85.0,
        (0.0, -9.0, 0.6), (2.0275185664391544, 0.0, 0.0), 85.0),
    ('fast tilt down', 'wide, low angle', '85mm'): (
        'tilt_down', 48,
        (0.0, -9.0, 0.6), (1.692415350056243, 0.0, -0.0), 85.0,
        (0.0, -9.0, 0.6), (1.3573121336733318, 0.0, 0.0), 85.0),
    ('fast zoom in', 'wide, low angle', '85mm'): (
        'zoom_in', 48,
        (0.0, -9.0, 0.6), (1.692415350056243, 0.0, -0.0), 85.0,
        (0.0, -9.0, 0.6), (1.692415350056243, 0.0, -0.0), 193.8),
    ('fast zoom out', 'wide, low angle', '85mm'): (
        'zoom_out', 48,
        (0.0, -9.0, 0.6), (1.692415350056243, 0.0, -0.0), 85.0,
        (0.0, -9.0, 0.6), (1.692415350056243, 0.0, -0.0), 37.28070175438596),
    ('fast orbit left', 'wide, low angle', '85mm'): (
        'orbit_left', 48,
        (0.0, -9.0, 0.6), (1.692415350056243, 0.0, -0.0), 85.0,
        (-6.688303429296548, -6.022175457229724, 0.6), (1.692415350056243, 0.0, -0.8377580409572781), 85.0),
    ('fast orbit right', 'wide, low angle', '85mm'): (
        'orbit_right', 48,
        (0.0, -9.0, 0.6), (1.692415350056243, 0.0, -0.0), 85.0,
        (6.688303429296548, -6.022175457229724, 0.6), (1.692415350056243, 0.0, 0.8377580409572781), 85.0),
    ('slow static', 'close-up, overhead', '24mm'): (
        'static', 48,
        (0.0, -1.2, 6.0), (0.2721458905311873, 0.0, -0.0), 24.0,
        (0.0, -1.2, 6.0), (0.2721458905311873, 0.0, -0.0), 24.0),
    ('slow dolly in', 'close-up, overhead', '24mm'): (
        'dolly_in', 48,
        (0.0, -1.2, 6.0), (0.2721458905311873, 0.0, -0.0), 24.0,
        (0.0, -0.948, 6.0), (0.21699390556448384, 0.0, -0.0), 24.0),
    ('slow dolly out', 'close-up, overhead', '24mm'): (
        'dolly_out', 48,
        (0.0, -1.2, 6.0), (0.2721458905311873, 0.0, -0.0), 24.0,
        (0.0, -1.452, 6.0), (0.325652429801226, 0.0, -0.0), 24.0),
    ('slow track left', 'close-up, overhead', '24mm'): (
        'track_left', 48,
        (0.0, -1.2, 6.0), (0.2721458905311873, 0.0, -0.0), 24.0,
        (-1.2, -1.2, 6.0), (0.3758981464118576, 0.0, -0.7853981633974483), 24.0),
    ('slow track right', 'close-up, overhead', '24mm'): (
        'track_right', 48,
        (0.0, -1.2, 6.0), (0.2721458905311873, 0.0, -0.0), 24.0,
        (1.2, -1.2, 6.0), (0.3758981464118576, 0.0, 0.7853981633974483), 24.0),
    ('slow crane up', 'close-up, overhead', '24mm'): (
        'crane_up', 48,
        (0.0, -1.2, 6.0), (0.2721458905311873, 0.0, -0.0), 24.0,
        (0.0, -1.2, 7.08), (0.21945603740758668, 0.0, -0.0), 24.0),
    ('slow crane down', 'close-up, overhead', '24mm'): (
        'crane_down', 48,
        (0.0, -1.2, 6.0), (0.2721458905311873, 0.0, -0.0), 24.0,
        (0.0, -1.2, 4.92), (0.3567270763852024, 0.0, -0.0), 24.0),
    ('slow pan left', 'close-up, overhead', '24mm'): (
        'pan_left', 48,
        (0.0, -1.2, 6.0), (0.2721458905311873, 0.0, -0.0), 24.0,
        (0.0, -1.2, 6.0), (0.2721458905311873, 0.0, 0.20943951023931956), 24.0),
    ('slow pan right', 'close-up, overhead', '24mm'): (
        'pan_right', 48,
        (0.0, -1.2, 6.0), (0.2721458905311873, 0.0, -0.0), 24.0,
        (0.0, -1.2, 6.0), (0.2721458905311873, 0.0, -0.20943951023931956), 24.0),
    ('slow tilt up', 'close-up, overhead', '24mm'): (
        'tilt_up', 48,
        (0.0, -1.2, 6.0), (0.2721458905311873, 0.0, -0.0), 24.0,
        (0.0, -1.2, 6.0), (0.397809596674779, 0.0, 0.0), 24.0),
    ('slow tilt down', 'close-up, overhead', '24mm'): (
        'tilt_down', 48,
        (0.0, -1.2, 6.0), (0.2721458905311873, 0.0, -0.0), 24.0,
        (0.0, -1.2, 6.0), (0.1464821843875956, 0.0, 0.0), 24.0),
    ('slow zoom in', 'close-up, overhead', '24mm'): (
        'zoom_in', 48,
        (0.0, -1.2, 6.0), (0.2721458905311873, 0.0, -0.0), 24.0,
        (0.0, -1.2, 6.0), (0.2721458905311873, 0.0, -0.0), 35.519999999999996),
    ('slow zoom out', 'close-up, overhead', '24mm'): (
        'zoom_out', 48,
        (0.0, -1.2, 6.0), (0.2721458905311873, 0.0, -0.0), 24.0,
        (0.0, -1.2, 6.0), (0.2721458905311873, 0.0, -0.0), 16.216216216216218),
    ('slow orbit left', 'close-up, overhead', '24mm'): (
        'orbit_left', 48,
        (0.0, -1.2, 6.0), (0.2721458905311873, 0.0, -0.0), 24.0,
        (-0.3708203932499369, -1.141267819554184, 6.0), (0.2721458905311873, 0.0, -0.31415926535897937), 24.0),
    ('slow orbit right', 'close-up, overhead', '24mm'): (
        'orbit_right', 48,
        (0.0, -1.2, 6.0), (0.2721458905311873, 0.0, -0.0), 24.0,
        (0.3708203932499369, -1.141267819554184, 6.0), (0.2721458905311873, 0.0, 0.31415926535897937), 24.0),
}


@pytest.mark.parametrize("key", sorted(PINNED))
def test_azimuth_zero_without_elevation_is_bit_for_bit_unchanged(key):
    camera_move, framing, lens = key
    blocking = block_shot(
        _shot(duration_s=2, camera_move=camera_move, framing=framing, lens=lens)
    )
    k0, k1 = blocking.keyframes
    actual = (
        blocking.move, blocking.frame_end,
        k0.location, k0.rotation_euler, k0.focal_length_mm,
        k1.location, k1.rotation_euler, k1.focal_length_mm,
    )
    # repr pins every bit, including the sign of a zero.
    assert repr(actual) == repr(PINNED[key])
    assert blocking.notes == []
    assert blocking.azimuth_deg == 0.0


def test_the_pin_covers_every_move_kind():
    assert {value[0] for value in PINNED.values()} == set(MOVE_KINDS)


def test_explicit_azimuth_zero_is_also_unchanged():
    for key in PINNED:
        camera_move, framing, lens = key
        shot = _shot(duration_s=2, camera_move=camera_move, framing=framing, lens=lens)
        plain, explicit = block_shot(shot), block_shot(shot, azimuth_deg=0)
        assert repr(plain.keyframes) == repr(explicit.keyframes)


@pytest.mark.parametrize(
    "azimuth,expected_xy",
    [
        (0, (0.0, -3.0)),
        (45, (3 * math.sqrt(0.5), -3 * math.sqrt(0.5))),
        (90, (3.0, 0.0)),
        (180, (0.0, 3.0)),
        (270, (-3.0, 0.0)),
        (315, (-3 * math.sqrt(0.5), -3 * math.sqrt(0.5))),
    ],
)
def test_azimuth_places_the_camera_on_the_framing_circle(azimuth, expected_xy):
    blocking = block_shot(_shot(framing="medium"), azimuth_deg=azimuth)
    start = blocking.keyframes[0]
    assert start.location[:2] == pytest.approx(expected_xy, abs=1e-9)
    assert start.location[2] == pytest.approx(1.6, abs=1e-9)  # height kept
    assert math.hypot(*start.location[:2]) == pytest.approx(3.0, abs=1e-9)
    _assert_looks_at_subject(start)
    assert blocking.azimuth_deg == azimuth


def test_azimuth_90_is_on_the_subjects_left_seeing_the_left_cheek():
    """The subject faces -Y, so its left side is +X: at 90 the camera is
    there, looking back along -X, and the subject's front (-Y) is to the
    left of frame."""
    start = block_shot(_shot(), azimuth_deg=90).keyframes[0]
    assert start.location[0] > 0
    forward = _forward(start.rotation_euler)
    assert forward[0] == pytest.approx(-1.0, abs=0.01)
    assert _right(start.rotation_euler) == pytest.approx((0.0, 1.0, 0.0), abs=1e-9)


def test_increasing_azimuth_moves_the_camera_to_its_own_right():
    front = block_shot(_shot()).keyframes[0]
    turned = block_shot(_shot(), azimuth_deg=10).keyframes[0]
    moved = tuple(b - a for a, b in zip(front.location, turned.location))
    assert sum(m * r for m, r in zip(moved, _right(front.rotation_euler))) > 0


def test_azimuth_is_normalised_to_a_turn():
    assert block_shot(_shot(), azimuth_deg=-45).azimuth_deg == 315
    assert block_shot(_shot(), azimuth_deg=405).azimuth_deg == 45


@pytest.mark.parametrize("elevation", [0, 30, -20, 60, 89.9, 90])
@pytest.mark.parametrize("azimuth", [0, 45, 90, 180, 270, 315])
def test_elevation_places_the_camera_on_the_framing_sphere(azimuth, elevation):
    blocking = block_shot(_shot(framing="medium"), azimuth_deg=azimuth, elevation_deg=elevation)
    start = blocking.keyframes[0]
    a, e = math.radians(azimuth), math.radians(elevation)
    expected = (
        3 * math.cos(e) * math.sin(a),
        -3 * math.cos(e) * math.cos(a),
        1.7 + 3 * math.sin(e),
    )
    assert start.location == pytest.approx(expected, abs=1e-9)
    assert math.dist(start.location, SUBJECT) == pytest.approx(3.0, abs=1e-9)
    _assert_looks_at_subject(start)
    assert blocking.elevation_deg == elevation


@pytest.mark.parametrize("azimuth", [0, 45, 90, 180, 270, 315])
def test_top_down_is_finite_and_keeps_the_azimuth_as_heading(azimuth):
    start = block_shot(_shot(), azimuth_deg=azimuth, elevation_deg=90).keyframes[0]
    pitch, roll, yaw = start.rotation_euler
    assert all(math.isfinite(v) for v in start.rotation_euler)
    assert pitch == pytest.approx(0.0, abs=1e-12)  # straight down
    assert roll == 0.0
    assert yaw == pytest.approx(math.radians(azimuth), abs=1e-12)


def test_top_down_heading_is_continuous_with_just_below_vertical():
    for azimuth in (0, 45, 90, 180, 270, 315):
        vertical = block_shot(_shot(), azimuth_deg=azimuth, elevation_deg=90)
        almost = block_shot(_shot(), azimuth_deg=azimuth, elevation_deg=89.999999)
        yaw_v = vertical.keyframes[0].rotation_euler[2]
        yaw_a = almost.keyframes[0].rotation_euler[2]
        assert math.remainder(yaw_v - yaw_a, math.tau) == pytest.approx(0.0, abs=1e-9)


def test_look_at_straight_down_uses_the_fallback_heading():
    """With no horizontal offset any yaw aims at the target; the heading is
    the caller's, not rounding noise. The default fallback keeps the old 0."""
    assert look_at_rotation((0.0, 0.0, 5.0), SUBJECT) == (0.0, 0.0, 0.0)
    assert look_at_rotation((0.0, 0.0, 5.0), SUBJECT, fallback_yaw=1.25) == (0.0, 0.0, 1.25)
    # Rounding-sized offsets no longer swing the heading around.
    noisy = look_at_rotation((1e-17, -1e-17, 5.0), SUBJECT, fallback_yaw=0.5)
    assert noisy[2] == 0.5


def test_camera_on_the_target_stays_defined():
    assert look_at_rotation(SUBJECT, SUBJECT) == (math.pi / 2, 0.0, 0.0)


def test_elevation_below_ground_is_raised_with_a_note():
    blocking = block_shot(_shot(framing="wide"), elevation_deg=-30)
    start = blocking.keyframes[0]
    assert start.location[2] == pytest.approx(0.1)
    assert any("below the ground" in note for note in blocking.notes)
    assert blocking.elevation_deg > -30  # reports where it actually is
    _assert_looks_at_subject(start)


@pytest.mark.parametrize("elevation", [-91, 90.5, float("nan"), float("inf")])
def test_elevation_out_of_range_is_refused(elevation):
    with pytest.raises(ValueError):
        block_shot(_shot(), elevation_deg=elevation)


def test_camera_blocking_defaults_keep_old_constructors_working():
    blocking = CameraBlocking("s", [], 1, 2, 24, MOVE_STATIC, 50.0)
    assert (blocking.azimuth_deg, blocking.elevation_deg) == (0.0, 0.0)


def test_height_mode_reports_its_actual_elevation():
    blocking = block_shot(_shot(framing="medium, overhead"))
    assert blocking.elevation_deg == pytest.approx(math.degrees(math.atan2(6.0 - 1.7, 3.0)))


# ---------------------------------------------------------------------- #
# Angle prose                                                             #
# ---------------------------------------------------------------------- #


@pytest.mark.parametrize(
    "framing,azimuth",
    [
        ("medium, three-quarter right", 45),
        ("three quarter left", 315),
        ("3/4 right, wide", 45),
        ("¾ left", 315),
        ("left three-quarter view", 315),
        ("profile right", 90),
        ("close-up, profile left", 270),
        ("right profile", 90),
        ("from behind", 180),
        ("wide back view", 180),
        ("rear three-quarter right", 135),
        ("rear 3/4 left", 225),
        ("rear three-quarter", 135),
        ("over the shoulder", 210),
        ("over the right shoulder", 210),
        ("over-the-shoulder left", 150),
        ("over the left shoulder", 150),
        ("OTS right", 210),
        ("front", 0),
        ("medium, frontal", 0),
    ],
)
def test_framing_prose_sets_the_azimuth(framing, azimuth):
    assert parse_angle(framing) == azimuth
    assert block_shot(_shot(framing=framing)).azimuth_deg == azimuth


@pytest.mark.parametrize(
    "framing",
    ["medium", "wide, low angle", "three-quarter shot", "in profile", "backlit", "background", "", "askew"],
)
def test_unrecognised_angle_wording_behaves_exactly_as_before(framing):
    assert parse_angle(framing) is None
    blocking = block_shot(_shot(framing=framing))
    notes: list[str] = []
    distance, height = parse_framing(framing, notes)
    # In front, exactly where the pre-angle code put it, with only its notes.
    assert blocking.azimuth_deg == 0.0
    assert repr(blocking.keyframes[0].location) == repr((0.0, -distance, height))
    assert blocking.notes == notes


@pytest.mark.parametrize(
    "framing,height",
    [
        ("three-quarter left, low angle", 0.6),
        ("profile right, high angle", 3.2),
        ("from behind, overhead", 6.0),
        ("rear three-quarter left, bird's eye", 8.0),
        ("front, ground level", 0.15),
        ("over the shoulder, eye level", 1.6),
    ],
)
def test_height_phrases_combine_with_an_azimuth(framing, height):
    blocking = block_shot(_shot(framing="medium " + framing))
    start = blocking.keyframes[0]
    assert start.location[2] == height
    assert math.hypot(*start.location[:2]) == pytest.approx(3.0, abs=1e-9)
    assert blocking.azimuth_deg == parse_angle(framing)
    _assert_looks_at_subject(start)
    assert blocking.notes == []


def test_explicit_elevation_beats_a_height_phrase_and_says_so():
    blocking = block_shot(_shot(framing="medium, low angle"), elevation_deg=30)
    assert blocking.keyframes[0].location[2] == pytest.approx(1.7 + 1.5)
    assert blocking.elevation_deg == 30
    assert any("'low angle'" in note and "ignored" in note for note in blocking.notes)


def test_explicit_azimuth_beats_angle_prose_and_says_so():
    blocking = block_shot(_shot(framing="medium, profile left"), azimuth_deg=45)
    assert blocking.azimuth_deg == 45
    assert any("ignored" in note for note in blocking.notes)


def test_no_note_without_a_conflict():
    blocking = block_shot(_shot(framing="medium"), azimuth_deg=90, elevation_deg=10)
    assert blocking.notes == []


# ---------------------------------------------------------------------- #
# Moves compose with the angle                                            #
# ---------------------------------------------------------------------- #

AZIMUTHS = (0, 45, 90, 135, 180, 225, 270, 315)


def _block(move, azimuth, elevation=None, **kw):
    return block_camera(move, duration_s=2, distance_m=4.0, azimuth_deg=azimuth, elevation_deg=elevation, **kw)


@pytest.mark.parametrize("azimuth", AZIMUTHS)
def test_dolly_travels_along_the_cameras_own_line(azimuth):
    for move, sign in ((MOVE_DOLLY_IN, -1), (MOVE_DOLLY_OUT, 1)):
        start, end = _block(move, azimuth).keyframes
        assert end.location[2] == start.location[2]
        # Same ray from the subject's axis, distance changed by 35%.
        assert math.atan2(*end.location[:2]) == pytest.approx(math.atan2(*start.location[:2]), abs=1e-9)
        assert math.hypot(*end.location[:2]) == pytest.approx(4.0 + sign * 1.4, abs=1e-9)
        _assert_looks_at_subject(end)


@pytest.mark.parametrize("azimuth", AZIMUTHS)
@pytest.mark.parametrize("elevation", [30, 90])
def test_dolly_on_the_sphere_heads_for_the_look_at_point(azimuth, elevation):
    start, end = _block(MOVE_DOLLY_IN, azimuth, elevation).keyframes
    assert math.dist(end.location, SUBJECT) == pytest.approx(4.0 - 1.4, abs=1e-9)
    assert _unit(tuple(e - s for s, e in zip(start.location, end.location))) == pytest.approx(
        _forward(start.rotation_euler), abs=1e-9)


@pytest.mark.parametrize("azimuth", AZIMUTHS)
def test_track_slides_along_the_cameras_own_right(azimuth):
    for move, sign in ((MOVE_TRACK_RIGHT, 1), (MOVE_TRACK_LEFT, -1)):
        start, end = _block(move, azimuth).keyframes
        moved = tuple(e - s for s, e in zip(start.location, end.location))
        right = _right(start.rotation_euler)
        assert moved == pytest.approx(tuple(sign * 2.0 * r for r in right), abs=1e-9)
        # Sideways: perpendicular to the line of sight.
        assert sum(m * f for m, f in zip(moved, _forward(start.rotation_euler))) == pytest.approx(0, abs=1e-9)
        _assert_looks_at_subject(end)


@pytest.mark.parametrize("azimuth", AZIMUTHS)
def test_orbit_sweeps_from_the_starting_azimuth(azimuth):
    for move, delta in ((MOVE_ORBIT_RIGHT, 30), (MOVE_ORBIT_LEFT, -30)):
        start, end = _block(move, azimuth).keyframes
        expected = math.radians(azimuth + delta)
        assert end.location == pytest.approx((4 * math.sin(expected), -4 * math.cos(expected), 1.6), abs=1e-9)
        _assert_looks_at_subject(end)


def test_orbit_from_top_down_turns_the_view():
    start, end = _block(MOVE_ORBIT_RIGHT, 45, 90).keyframes
    assert end.rotation_euler[2] - start.rotation_euler[2] == pytest.approx(math.radians(30))
    assert end.rotation_euler[0] == pytest.approx(0.0, abs=1e-12)


@pytest.mark.parametrize("azimuth", AZIMUTHS)
def test_crane_rises_from_the_starting_height(azimuth):
    start, end = _block(MOVE_CRANE_UP, azimuth, 20).keyframes
    assert end.location[:2] == start.location[:2]
    assert end.location[2] == pytest.approx(start.location[2] + 1.8)
    _assert_looks_at_subject(end)
    down = _block(MOVE_CRANE_DOWN, azimuth).keyframes[1]
    assert down.location[2] == pytest.approx(0.1)  # 1.6 - 1.8, floored


@pytest.mark.parametrize("azimuth", AZIMUTHS)
def test_zoom_pan_and_tilt_hold_position_at_any_azimuth(azimuth):
    for move in (MOVE_ZOOM_IN, MOVE_ZOOM_OUT, MOVE_PAN_LEFT, MOVE_PAN_RIGHT, MOVE_TILT_UP, MOVE_TILT_DOWN):
        start, end = _block(move, azimuth).keyframes
        assert end.location == start.location
    pan = _block(MOVE_PAN_LEFT, azimuth).keyframes
    assert pan[1].rotation_euler[2] - pan[0].rotation_euler[2] == pytest.approx(math.radians(20))
    tilt = _block(MOVE_TILT_UP, azimuth).keyframes
    assert tilt[1].rotation_euler[0] - tilt[0].rotation_euler[0] == pytest.approx(math.radians(12))


@pytest.mark.parametrize("move", MOVE_KINDS)
def test_every_move_kind_works_at_every_angle(move):
    for azimuth in AZIMUTHS:
        for elevation in (None, -10, 45, 90):
            blocking = _block(move, azimuth, elevation)
            assert blocking.move == move
            for keyframe in blocking.keyframes:
                assert all(math.isfinite(v) for v in (*keyframe.location, *keyframe.rotation_euler))


@pytest.mark.parametrize("move", ["vertigo", "Dolly_In", "", None, 3, ["static"]])
def test_block_camera_refuses_an_unknown_move(move):
    with pytest.raises(ValueError, match="move must be one of") as error:
        block_camera(move, duration_s=1)
    assert repr(move) in str(error.value)


@pytest.mark.parametrize("argument", ["speed", "distance_m", "height_m", "lens_mm", "duration_s",
                                      "azimuth_deg", "elevation_deg"])
@pytest.mark.parametrize("value", ["normal", "1.0", True, False, None, float("nan"), float("inf"),
                                   -float("inf"), [1.0], 1j])
def test_block_camera_refuses_a_non_number_naming_the_argument(argument, value):
    if argument == "elevation_deg" and value is None:
        return  # None is how "no elevation" is said
    with pytest.raises(ValueError) as error:
        block_camera(MOVE_ORBIT_LEFT, **{"duration_s": 1, argument: value})
    assert argument in str(error.value) and repr(value) in str(error.value)


@pytest.mark.parametrize("argument", ["speed", "distance_m", "lens_mm", "duration_s"])
@pytest.mark.parametrize("value", [0, 0.0, -1, -0.5])
def test_block_camera_refuses_a_non_positive_size(argument, value):
    with pytest.raises(ValueError, match=f"{argument} must be greater than zero, got {value!r}"):
        block_camera(MOVE_ORBIT_LEFT, **{"duration_s": 1, argument: value})


@pytest.mark.parametrize("value", [-90.0001, 90.5, 180, -1000])
def test_block_camera_refuses_an_elevation_out_of_range(value):
    with pytest.raises(ValueError, match=f"elevation_deg must be between -90 and 90, got {float(value)!r}"):
        block_camera(MOVE_STATIC, duration_s=1, elevation_deg=value)


def test_block_camera_accepts_ints_and_negative_heights_and_azimuths():
    blocking = block_camera(MOVE_STATIC, duration_s=2, speed=1, distance_m=3, height_m=-0.5,
                            lens_mm=50, azimuth_deg=-90, elevation_deg=-90)
    assert blocking.azimuth_deg == 270.0 and blocking.frame_count == 48


@pytest.mark.parametrize("duration", [0, -3, 0.001])
def test_block_shot_still_blocks_a_missing_or_tiny_duration_as_one_frame(duration):
    """block_camera wants a positive duration; block_shot keeps its old
    behaviour of a single-frame block for such a shot."""
    from types import SimpleNamespace

    shot = SimpleNamespace(id="x", duration_s=duration, camera_move="static", lens="50mm", framing="medium")
    assert block_shot(shot, fps=24).frame_count == 1
    assert block_shot(SimpleNamespace(id="x"), fps=24).frame_count == 1  # no duration at all
