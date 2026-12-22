"""Tests for the editor's sequence model (moviecrew/sequence.py).

Pure and offline: sequences are built in memory, no media is read.
Property-style checks loop over a seeded `random.Random` so failures
reproduce.
"""

from __future__ import annotations

import dataclasses
import json
import math
import random
from fractions import Fraction

import pytest

from moviecrew.sequence import (
    COMMAND_OPS,
    set_clip_scene,
    set_clip_story_shot,
    set_clip_transition,
    transition_spans,
    TRANSITION_MAX_FRAMES,
    Canvas,
    Clip,
    FrameRate,
    Lane,
    LaneClip,
    MediaInfo,
    Sequence,
    SequenceError,
    Take,
    add_lane,
    add_lane_clip,
    add_take,
    apply,
    clip_at,
    clip_start,
    duration,
    from_legacy_cut,
    insert_clip,
    lane_clip_start,
    move_clip,
    move_lane_clip,
    remove_clip,
    GAIN_MAX_DB,
    GAIN_MIN_DB,
    relane_lane_clip,
    remove_lane,
    reorder_lane,
    remove_lane_clip,
    remove_take,
    rename_lane,
    select_take,
    set_canvas,
    set_clip_gain,
    set_clip_mute,
    set_lane_clip_fades,
    set_lane_clip_gain,
    set_lane_clip_mute,
    split_clip,
    to_legacy_cut,
    trim_clip,
    trim_lane_clip,
    validate,
)

NTSC = FrameRate(30000, 1001)


def clip(clip_id, length=48, media="v1", source_in=0, **kwargs):
    return Clip(clip_id, (Take(media, source_in, source_in + length),), **kwargs)


def lane_clip(clip_id, length=24, anchor_id=None, offset=0, media="song", source_in=0, **kwargs):
    return LaneClip(clip_id, media, source_in, source_in + length, anchor_id=anchor_id, offset=offset, **kwargs)


def lane(lane_id, *clips, kind="music", name=None):
    return Lane(lane_id, kind, name or lane_id, clips)


def base():
    """A (0-48), B (48-96, source 10-58), C (96-120); a music bed from the
    start and an effect connected to B, 5 frames in (absolute 53)."""
    return Sequence(
        primary=(clip("A", 48, "v1"), clip("B", 48, "v2", source_in=10), clip("C", 24, "v3")),
        lanes=(
            lane("music", lane_clip("m1", 100)),
            lane("fx", lane_clip("e1", 10, anchor_id="B", offset=5, media="door"), kind="effects"),
        ),
    )


def ids(sequence):
    return [c.id for c in sequence.primary]


# --- frame rate --------------------------------------------------------------


def test_frame_rates_are_stored_reduced_so_equal_rates_compare_equal():
    assert FrameRate(48, 2) == FrameRate(24, 1)
    assert (FrameRate(48, 2).num, FrameRate(48, 2).den) == (24, 1)
    assert FrameRate() == FrameRate(24, 1)


@pytest.mark.parametrize("num,den", [(0, 1), (24, 0), (-24, 1), (24.0, 1), (True, 1), ("24", 1)])
def test_a_frame_rate_must_be_two_positive_whole_numbers(num, den):
    with pytest.raises(SequenceError, match="frame rate"):
        FrameRate(num, den)


def test_seconds_round_to_the_nearest_frame():
    rate = FrameRate(24, 1)
    assert rate.to_frames(1) == 24
    assert rate.to_frames(1.0) == 24
    assert rate.to_frames(0.02) == 0  # 0.48 frames
    assert rate.to_frames(0.03) == 1  # 0.72 frames
    assert rate.to_frames(Fraction(1, 24)) == 1


def test_an_exact_half_frame_rounds_up_to_the_later_frame():
    rate = FrameRate(24, 1)
    # Exactly representable floats landing exactly on half frames.
    assert rate.to_frames(0.0625) == 2   # 1.5 frames
    assert rate.to_frames(0.1875) == 5   # 4.5 frames: half-to-even would give 4
    assert rate.to_frames(0.3125) == 8   # 7.5 frames
    assert rate.to_frames(-0.0625) == -1  # -1.5 frames: toward the later frame
    assert rate.to_frames(Fraction(1, 48)) == 1


def test_ntsc_rates_convert_exactly():
    assert NTSC.to_frames(Fraction(1001, 1000)) == 30
    assert NTSC.to_seconds(30) == 1.001
    assert NTSC.to_frames(60) == 1798      # 1798.2 frames
    assert NTSC.to_frames(3600) == 107892  # 107892.1 frames: no drift from a float fps
    assert NTSC.to_seconds(107892) == pytest.approx(3599.9964, abs=1e-4)


@pytest.mark.parametrize("rate", [FrameRate(24, 1), NTSC, FrameRate(25, 1), FrameRate(24000, 1001)])
def test_every_frame_survives_a_trip_through_seconds(rate):
    for frames in list(range(0, 3000)) + [10**6, 10**7 + 3]:
        seconds = rate.to_seconds(frames)
        assert isinstance(seconds, float)
        assert rate.to_frames(seconds) == frames


@pytest.mark.parametrize("value", ["1", True, None, math.nan, math.inf, [1]])
def test_seconds_conversion_rejects_anything_but_a_finite_number(value):
    with pytest.raises(SequenceError):
        FrameRate().to_frames(value)


def test_frames_to_seconds_only_takes_whole_frames():
    with pytest.raises(SequenceError):
        FrameRate().to_seconds(1.5)


# --- value types -------------------------------------------------------------


@pytest.mark.parametrize("source_in,source_out", [(10, 10), (10, 9), (-1, 5), (0.0, 5), (0, "5"), (True, 5)])
def test_a_range_must_be_whole_frames_and_hold_at_least_one(source_in, source_out):
    with pytest.raises(SequenceError):
        Take("v1", source_in, source_out)


def test_a_take_needs_a_media_id():
    with pytest.raises(SequenceError, match="media_id"):
        Take("", 0, 1)


def test_a_clip_is_as_long_as_its_active_take():
    c = Clip("a", (Take("v1", 0, 48), Take("v2", 10, 20)), active=1)
    assert c.take == Take("v2", 10, 20)
    assert c.length == 10


@pytest.mark.parametrize("kwargs,message", [
    (dict(takes=()), "at least one take"),
    (dict(active=2), "active take 2"),
    (dict(active=-1), "active take -1"),
    (dict(active=True), "whole number"),
    (dict(mute=1), "true or false"),
    (dict(gain_db=math.nan), "finite"),
    (dict(gain_db="3"), "finite"),
    (dict(gain_db=24.5), r"between -96 and \+24 dB"),
    (dict(gain_db=-96.01), r"between -96 and \+24 dB"),
    (dict(id=""), "clip id"),
    (dict(takes=("v1",)), "only Take"),
])
def test_a_clip_rejects_invalid_fields(kwargs, message):
    fields = dict(id="a", takes=(Take("v1", 0, 48), Take("v2", 0, 24)), active=0, mute=False, gain_db=0.0)
    fields.update(kwargs)
    with pytest.raises(SequenceError, match=message):
        Clip(**fields)


def test_lists_are_frozen_into_tuples_and_gain_into_a_float():
    c = Clip("a", [Take("v1", 0, 48)], gain_db=3)
    assert isinstance(c.takes, tuple)
    assert isinstance(c.gain_db, float)
    s = Sequence(primary=[c], lanes=[Lane("l", "music", "Music", [])])
    assert isinstance(s.primary, tuple) and isinstance(s.lanes, tuple) and isinstance(s.lanes[0].clips, tuple)
    hash(s)


def test_model_objects_cannot_be_mutated():
    s = base()
    with pytest.raises(dataclasses.FrozenInstanceError):
        s.primary = ()
    with pytest.raises(dataclasses.FrozenInstanceError):
        s.primary[0].active = 1


def test_gain_stays_within_the_mixer_limits():
    assert (GAIN_MIN_DB, GAIN_MAX_DB) == (-96.0, 24.0)
    assert clip("a", gain_db=GAIN_MAX_DB).gain_db == 24.0
    assert clip("a", gain_db=GAIN_MIN_DB).gain_db == -96.0
    assert lane_clip("x", gain_db=24).gain_db == 24.0
    for bad in (600, 24.0001, -97, -1e9):
        with pytest.raises(SequenceError, match=r"between -96 and \+24 dB"):
            lane_clip("x", gain_db=bad)
        with pytest.raises(SequenceError, match=r"between -96 and \+24 dB"):
            set_clip_gain(base(), "A", bad)
    with pytest.raises(SequenceError, match=r"set_lane_clip_gain\.gain_db must be between"):
        apply(base(), {"op": "set_lane_clip_gain", "lane_clip_id": "m1", "gain_db": 600})
    data = base().to_dict()
    data["primary"][0]["gain_db"] = 600
    with pytest.raises(SequenceError, match=r"primary\[0\]\.gain_db must be between"):
        Sequence.from_dict(data)


def test_lane_clip_fades_may_fill_but_not_exceed_its_length():
    assert lane_clip("x", 48, fade_in=24, fade_out=24).fade_out == 24
    with pytest.raises(SequenceError, match="shorten the fades"):
        lane_clip("x", 48, fade_in=24, fade_out=25)
    with pytest.raises(SequenceError, match="at least 0"):
        lane_clip("x", 48, fade_in=-1)


def test_a_lane_clip_anchor_must_be_a_non_empty_id_or_none():
    with pytest.raises(SequenceError, match="anchor_id"):
        lane_clip("x", anchor_id="")


@pytest.mark.parametrize("kind", ["music", "dialogue", "effects", "video"])
def test_a_lane_has_one_of_four_kinds(kind):
    assert Lane("l", kind, "Name").kind == kind


def test_a_lane_rejects_an_unknown_kind_or_empty_name():
    with pytest.raises(SequenceError, match="kind"):
        Lane("l", "subtitles", "Name")
    with pytest.raises(SequenceError, match="name"):
        Lane("l", "music", "  ")


def test_canvas_accepts_exactly_what_the_legacy_cut_accepts():
    for aspect in ("16:9", "9:16", "1:1"):
        for fit in ("contain", "cover"):
            for resolution in ("480p", "720p", "1080p", "1440p", "4K"):
                Canvas(aspect, fit, resolution)
    for bad in (dict(aspect_ratio="4:3"), dict(fit="stretch"), dict(resolution="8K"), dict(resolution=720)):
        with pytest.raises(SequenceError):
            Canvas(**bad)


# --- sequence invariants -----------------------------------------------------


def test_primary_clip_ids_must_be_unique():
    with pytest.raises(SequenceError, match="appears twice"):
        Sequence(primary=(clip("a"), clip("a")))


def test_lane_ids_must_be_unique():
    with pytest.raises(SequenceError, match="two lanes"):
        Sequence(lanes=(lane("l"), lane("l")))


def test_a_lane_clip_cannot_share_an_id_with_any_other_clip():
    with pytest.raises(SequenceError, match="more than once"):
        Sequence(primary=(clip("a"),), lanes=(lane("l", lane_clip("a")),))
    with pytest.raises(SequenceError, match="more than once"):
        Sequence(lanes=(lane("l", lane_clip("x")), lane("k", lane_clip("x"))))


def test_a_lane_clip_must_be_anchored_to_a_primary_clip():
    with pytest.raises(SequenceError, match="not a clip on the primary storyline"):
        Sequence(primary=(clip("a"),), lanes=(lane("l", lane_clip("x", anchor_id="nope")),))


def test_a_negative_offset_may_not_reach_before_the_sequence_start():
    primary = (clip("a", 48), clip("b", 48))
    ok = Sequence(primary=primary, lanes=(lane("l", lane_clip("x", anchor_id="b", offset=-48)),))
    assert lane_clip_start(ok, "x") == 0
    with pytest.raises(SequenceError, match="before the sequence begins"):
        Sequence(primary=primary, lanes=(lane("l", lane_clip("x", anchor_id="b", offset=-49)),))
    with pytest.raises(SequenceError, match="before the sequence begins"):
        Sequence(lanes=(lane("l", lane_clip("x", offset=-1)),))


def test_clips_in_one_lane_may_touch_but_not_overlap():
    touching = Sequence(lanes=(lane("l", lane_clip("x", 24), lane_clip("y", 24, offset=24)),))
    assert lane_clip_start(touching, "y") == 24
    with pytest.raises(SequenceError, match="would overlap"):
        Sequence(lanes=(lane("l", lane_clip("x", 24), lane_clip("y", 24, offset=23)),))


def test_clips_in_different_lanes_may_overlap():
    Sequence(lanes=(lane("l", lane_clip("x", 24)), lane("k", lane_clip("y", 24))))


def test_a_sequence_rejects_the_wrong_component_types():
    with pytest.raises(SequenceError, match="rate"):
        Sequence(rate=24)
    with pytest.raises(SequenceError, match="canvas"):
        Sequence(canvas="16:9")
    with pytest.raises(SequenceError, match="only Clip"):
        Sequence(primary=(Take("v1", 0, 1),))
    with pytest.raises(SequenceError):
        Sequence(primary="abc")


# --- queries -----------------------------------------------------------------


def test_duration_is_the_length_of_the_primary_storyline():
    assert duration(Sequence()) == 0
    # The 100-frame music bed outlasts nothing here; a longer one would not count.
    assert duration(base()) == 120
    long_music = Sequence(primary=(clip("a", 10),), lanes=(lane("l", lane_clip("x", 500)),))
    assert duration(long_music) == 10


def test_clip_start_is_derived_from_the_lengths_before_it():
    s = base()
    assert [clip_start(s, i) for i in ("A", "B", "C")] == [0, 48, 96]
    with pytest.raises(SequenceError, match="no clip 'Z'"):
        clip_start(s, "Z")


def test_clip_at_finds_the_clip_and_its_source_frame():
    s = base()
    assert clip_at(s, 0) == (s.primary[0], 0)
    assert clip_at(s, 47) == (s.primary[0], 47)
    assert clip_at(s, 48) == (s.primary[1], 10)  # B's source starts at 10
    assert clip_at(s, 119) == (s.primary[2], 23)
    assert clip_at(s, 120) is None
    assert clip_at(s, -1) is None
    assert clip_at(Sequence(), 0) is None
    with pytest.raises(SequenceError):
        clip_at(s, 1.0)


def test_lane_clip_start_adds_the_offset_to_its_anchor():
    s = base()
    assert lane_clip_start(s, "m1") == 0
    assert lane_clip_start(s, "e1") == 53
    with pytest.raises(SequenceError, match="no lane clip"):
        lane_clip_start(s, "A")


# --- primary storyline operations --------------------------------------------


def test_operations_never_modify_their_input():
    s = base()
    snapshot = json.dumps(s.to_dict())
    insert_clip(s, 0, clip("N"))
    remove_clip(s, "B")
    move_clip(s, "C", 0)
    trim_clip(s, "A", 5, 20)
    split_clip(s, "B", 60, new_id="B2")
    add_take(s, "A", Take("alt", 0, 10))
    set_clip_mute(s, "A", True)
    set_clip_gain(s, "A", -6)
    add_lane(s, lane("new"))
    remove_lane(s, "music")
    move_lane_clip(s, "e1", None, 0)
    set_lane_clip_fades(s, "m1", 10, 10)
    assert json.dumps(s.to_dict()) == snapshot


def test_inserting_a_clip_ripples_everything_after_it():
    s = insert_clip(base(), 1, clip("N", 12))
    assert ids(s) == ["A", "N", "B", "C"]
    assert clip_start(s, "B") == 60
    assert lane_clip_start(s, "e1") == 65  # connected to B, moved with it
    assert lane_clip_start(s, "m1") == 0   # anchored to the start, stayed
    assert ids(insert_clip(base(), 0, clip("N"))) == ["N", "A", "B", "C"]
    assert ids(insert_clip(base(), 3, clip("N"))) == ["A", "B", "C", "N"]


@pytest.mark.parametrize("index", [-1, 4, 1.0])
def test_inserting_outside_the_storyline_is_refused(index):
    with pytest.raises(SequenceError):
        insert_clip(base(), index, clip("N"))


def test_inserting_a_duplicate_id_or_a_non_clip_is_refused():
    with pytest.raises(SequenceError, match="appears twice"):
        insert_clip(base(), 0, clip("A"))
    with pytest.raises(SequenceError, match="needs a Clip"):
        insert_clip(base(), 0, {"id": "N"})


def test_removing_a_clip_closes_the_gap():
    s = remove_clip(base(), "A")
    assert ids(s) == ["B", "C"]
    assert clip_start(s, "C") == 48
    assert lane_clip_start(s, "e1") == 5
    with pytest.raises(SequenceError, match="no clip"):
        remove_clip(base(), "Z")


def test_a_removed_clip_keeps_its_music():
    s = remove_clip(base(), "B")
    effect = s.lanes[1].clips[0]
    assert effect.anchor_id is None
    assert effect.offset == 53
    assert lane_clip_start(s, "e1") == 53  # exactly where it played before


def test_removing_a_clip_keeps_a_negatively_offset_connected_clip_where_it_was():
    s = Sequence(primary=(clip("a", 48), clip("b", 48)),
                 lanes=(lane("l", lane_clip("x", anchor_id="b", offset=-20)),))
    after = remove_clip(s, "b")
    assert after.lanes[0].clips[0] == lane_clip("x", anchor_id=None, offset=28)


def test_a_removal_whose_ripple_would_overlap_lane_clips_is_refused():
    s = Sequence(
        primary=(clip("A", 48), clip("B", 48), clip("C", 24)),
        lanes=(lane("l", lane_clip("bed", 50), lane_clip("hit", 10, anchor_id="C")),),
    )
    with pytest.raises(SequenceError, match="would overlap"):
        remove_clip(s, "B")


def test_moving_a_clip_carries_its_connected_clips_along():
    s = move_clip(base(), "B", 0)
    assert ids(s) == ["B", "A", "C"]
    assert lane_clip_start(s, "e1") == 5
    assert ids(move_clip(base(), "A", 2)) == ["B", "C", "A"]
    assert ids(move_clip(base(), "B", 1)) == ["A", "B", "C"]


@pytest.mark.parametrize("index", [-1, 3, "0"])
def test_moving_a_clip_outside_the_storyline_is_refused(index):
    with pytest.raises(SequenceError):
        move_clip(base(), "A", index)


def test_trimming_a_clip_ripples_the_rest_of_the_storyline():
    s = trim_clip(base(), "A", 6, 30)
    assert s.primary[0].take == Take("v1", 6, 30)
    assert clip_start(s, "B") == 24
    assert lane_clip_start(s, "e1") == 29
    assert duration(s) == 96


def picture_under(sequence, lane_clip_id):
    """The (primary clip id, source frame) a lane clip starts under."""
    found, source_frame = clip_at(sequence, lane_clip_start(sequence, lane_clip_id))
    return found.id, source_frame


def test_a_head_trim_keeps_connected_clips_under_the_same_picture_frame():
    before = picture_under(base(), "e1")
    assert before == ("B", 15)
    shorter = trim_clip(base(), "B", 13, 58)  # 3 frames off the head
    assert shorter.lanes[1].clips[0].offset == 2
    assert picture_under(shorter, "e1") == before
    longer = trim_clip(base(), "B", 4, 58)  # 6 frames back onto the head
    assert longer.lanes[1].clips[0].offset == 11
    assert picture_under(longer, "e1") == before


def test_a_tail_trim_leaves_connected_clips_where_they_are():
    s = trim_clip(base(), "B", 10, 40)
    assert s.lanes[1].clips[0].offset == 5
    assert lane_clip_start(s, "e1") == 53


def test_a_head_trim_moves_only_the_trimmed_clips_connected_clips():
    s = add_lane(base(), lane("late", lane_clip("c1", 4, anchor_id="C", offset=1)))
    after = trim_clip(s, "B", 13, 58)
    assert after.lanes[0].clips[0] == s.lanes[0].clips[0]  # the bed is untouched
    assert after.lanes[2].clips[0].offset == 1              # C's clip only ripples
    assert lane_clip_start(after, "c1") == 94


def test_a_head_trim_that_pushes_a_connected_clip_before_the_start_is_refused_by_name():
    s = Sequence(primary=(clip("A", 48),), lanes=(lane("l", lane_clip("x", anchor_id="A", offset=2)),))
    with pytest.raises(SequenceError, match="connected clip\\(s\\) 'x' 10 frame\\(s\\) earlier.*before the sequence begins"):
        trim_clip(s, "A", 10, 48)


def test_a_head_trim_that_pushes_a_connected_clip_into_its_neighbour_is_refused_by_name():
    s = Sequence(
        primary=(clip("A", 48), clip("B", 48)),
        lanes=(lane("l", lane_clip("bed", 50), lane_clip("hit", 5, anchor_id="B", offset=4)),),
    )
    with pytest.raises(SequenceError, match="^cannot trim 'B': .*'hit'.*would overlap"):
        trim_clip(s, "B", 3, 48)


def test_switching_takes_does_not_shift_connected_clips():
    s = select_take(add_take(base(), "B", Take("alt", 40, 100)), "B", 1)
    assert s.lanes[1].clips[0].offset == 5


def test_trimming_touches_only_the_active_take_of_an_audition():
    s = Sequence(primary=(Clip("a", (Take("v1", 0, 48), Take("v2", 0, 96)), active=1),))
    after = trim_clip(s, "a", 10, 20)
    assert after.primary[0].takes == (Take("v1", 0, 48), Take("v2", 10, 20))


def test_an_empty_or_inverted_trim_is_refused():
    with pytest.raises(SequenceError, match="half-open"):
        trim_clip(base(), "A", 20, 20)
    with pytest.raises(SequenceError):
        trim_clip(base(), "A", -1, 20)


def test_a_trim_whose_ripple_would_overlap_lane_clips_is_refused():
    s = Sequence(
        primary=(clip("A", 48), clip("B", 48)),
        lanes=(lane("l", lane_clip("bed", 60), lane_clip("hit", 10, anchor_id="B", offset=12)),),
    )
    with pytest.raises(SequenceError, match="would overlap"):
        trim_clip(s, "A", 0, 30)
    assert lane_clip_start(trim_clip(s, "A", 0, 60), "hit") == 72  # lengthening is fine


def test_a_trim_that_would_push_a_connected_clip_before_the_start_is_refused():
    s = Sequence(primary=(clip("A", 48), clip("B", 48)),
                 lanes=(lane("l", lane_clip("x", anchor_id="B", offset=-40)),))
    with pytest.raises(SequenceError, match="before the sequence begins"):
        trim_clip(s, "A", 0, 30)
    with pytest.raises(SequenceError, match="before the sequence begins") as refused:
        trim_clip(s, "A", 0, 30)
    assert "cannot trim" not in str(refused.value)  # a tail trim moves no connected clip


def test_a_blade_cut_splits_a_clip_in_two_at_a_timeline_frame():
    s = split_clip(base(), "B", 60, new_id="B2")
    assert ids(s) == ["A", "B", "B2", "C"]
    assert s.primary[1].take == Take("v2", 10, 22)
    assert s.primary[2].take == Take("v2", 22, 58)
    assert clip_start(s, "B2") == 60
    assert duration(s) == duration(base())


def test_both_halves_of_a_split_keep_mute_and_gain():
    s = Sequence(primary=(clip("a", 48, mute=True, gain_db=-3.0),))
    first, second = split_clip(s, "a", 10, new_id="b").primary
    assert (first.mute, first.gain_db) == (True, -3.0)
    assert (second.mute, second.gain_db) == (True, -3.0)


def test_a_split_without_a_new_id_gets_a_fresh_one():
    s = base()
    one = split_clip(s, "B", 60).primary[2].id
    two = split_clip(s, "B", 60).primary[2].id
    assert one != two and len(one) == 32 and one not in ids(s)


def test_splitting_an_audition_keeps_only_the_active_take_in_both_halves():
    s = Sequence(primary=(Clip("a", (Take("v1", 0, 48), Take("v2", 100, 200), Take("v3", 0, 10)), active=1),))
    first, second = split_clip(s, "a", 30, new_id="b").primary
    assert first.takes == (Take("v2", 100, 130),) and first.active == 0
    assert second.takes == (Take("v2", 130, 200),) and second.active == 0


def split_fixture():
    """B spans 48-96; connected clips before, just before, at and after frame 60."""
    return Sequence(
        primary=(clip("A", 48), clip("B", 48, "v2", source_in=10), clip("C", 24)),
        lanes=(lane("l",
                    lane_clip("early", 4, anchor_id="B", offset=-4),
                    lane_clip("before", 1, anchor_id="B", offset=11),
                    lane_clip("at", 4, anchor_id="B", offset=12),
                    lane_clip("late", 4, anchor_id="B", offset=30)),),
    )


def test_a_split_hands_connected_clips_to_the_half_they_sit_under():
    s = split_fixture()
    after = split_clip(s, "B", 60, new_id="B2")  # first half is 12 frames long
    anchors = {c.id: (c.anchor_id, c.offset) for c in after.lanes[0].clips}
    assert anchors == {"early": ("B", -4), "before": ("B", 11), "at": ("B2", 0), "late": ("B2", 18)}
    for name in anchors:
        assert lane_clip_start(after, name) == lane_clip_start(s, name)


def test_the_second_half_of_a_split_takes_its_own_sound_with_it():
    after = move_clip(split_clip(split_fixture(), "B", 60, new_id="B2"), "B2", 0)
    assert lane_clip_start(after, "at") == 0
    assert lane_clip_start(after, "late") == 18
    assert ids(after) == ["B2", "A", "B", "C"]
    assert clip_start(after, "B") == 84
    assert lane_clip_start(after, "early") == 80   # stayed with the first half
    assert lane_clip_start(after, "before") == 95


def test_connected_clips_before_the_cut_stay_with_the_first_half():
    s = split_clip(base(), "B", 54, new_id="B2")  # e1 starts at 53, one frame before the cut
    assert s.lanes[1].clips[0].anchor_id == "B"
    assert lane_clip_start(s, "e1") == 53


@pytest.mark.parametrize("frame", [48, 96, 0, 120, 47])
def test_a_split_must_fall_strictly_inside_the_clip(frame):
    with pytest.raises(SequenceError, match="cannot split"):
        split_clip(base(), "B", frame, new_id="B2")


def test_a_split_cannot_reuse_an_existing_id():
    with pytest.raises(SequenceError, match="appears twice"):
        split_clip(base(), "B", 60, new_id="C")
    with pytest.raises(SequenceError, match="more than once"):
        split_clip(base(), "B", 60, new_id="m1")


def test_adding_a_take_changes_nothing_on_the_timeline():
    s = add_take(base(), "A", Take("alt", 0, 10))
    assert s.primary[0].takes[-1] == Take("alt", 0, 10)
    assert s.primary[0].active == 0
    assert duration(s) == duration(base())
    with pytest.raises(SequenceError, match="needs a Take"):
        add_take(base(), "A", {"media_id": "alt"})


def test_selecting_a_take_switches_the_slot_and_ripples_its_length():
    s = select_take(add_take(base(), "A", Take("alt", 0, 10)), "A", 1)
    assert s.primary[0].take == Take("alt", 0, 10)
    assert clip_start(s, "B") == 10
    assert lane_clip_start(s, "e1") == 15
    with pytest.raises(SequenceError, match="active take 5"):
        select_take(s, "A", 5)


def test_a_take_switch_whose_ripple_would_overlap_lane_clips_is_refused():
    s = Sequence(
        primary=(Clip("A", (Take("v1", 0, 48), Take("v2", 0, 10))), clip("B", 48)),
        lanes=(lane("l", lane_clip("bed", 48), lane_clip("hit", 10, anchor_id="B")),),
    )
    with pytest.raises(SequenceError, match="would overlap"):
        select_take(s, "A", 1)


def test_the_last_take_of_a_clip_cannot_be_removed():
    with pytest.raises(SequenceError, match="only one take"):
        remove_take(base(), "A", 0)


def test_removing_a_take_keeps_the_active_one_active():
    takes = (Take("t0", 0, 10), Take("t1", 0, 20), Take("t2", 0, 30))
    s = Sequence(primary=(Clip("a", takes, active=1),))
    assert remove_take(s, "a", 0).primary[0].take == Take("t1", 0, 20)
    assert remove_take(s, "a", 2).primary[0].take == Take("t1", 0, 20)


def test_removing_the_active_take_activates_the_one_that_takes_its_place():
    takes = (Take("t0", 0, 10), Take("t1", 0, 20), Take("t2", 0, 30))
    middle = Sequence(primary=(Clip("a", takes, active=1),))
    assert remove_take(middle, "a", 1).primary[0].take == Take("t2", 0, 30)
    last = Sequence(primary=(Clip("a", takes, active=2),))
    assert remove_take(last, "a", 2).primary[0].take == Take("t1", 0, 20)


@pytest.mark.parametrize("index", [-1, 2, "0"])
def test_removing_a_take_that_does_not_exist_is_refused(index):
    s = Sequence(primary=(Clip("a", (Take("t0", 0, 10), Take("t1", 0, 20))),))
    with pytest.raises(SequenceError):
        remove_take(s, "a", index)


def test_mute_and_gain_are_set_per_clip():
    s = set_clip_gain(set_clip_mute(base(), "B", True), "B", -6)
    assert (s.primary[1].mute, s.primary[1].gain_db) == (True, -6.0)
    assert s.primary[0].mute is False
    with pytest.raises(SequenceError):
        set_clip_mute(base(), "B", "yes")
    with pytest.raises(SequenceError):
        set_clip_gain(base(), "B", math.inf)


def test_the_canvas_can_be_changed():
    assert set_canvas(base(), "9:16", "cover", "1080p").canvas == Canvas("9:16", "cover", "1080p")
    with pytest.raises(SequenceError):
        set_canvas(base(), "4:3", "cover", "1080p")


# --- lane operations ---------------------------------------------------------


def test_lanes_can_be_added_renamed_and_removed():
    s = add_lane(base(), Lane("dlg", "dialogue", "Dialogue"))
    assert [l.id for l in s.lanes] == ["music", "fx", "dlg"]
    s = rename_lane(s, "dlg", "Voice")
    assert s.lanes[2].name == "Voice"
    s = remove_lane(s, "music")
    assert [l.id for l in s.lanes] == ["fx", "dlg"]


def test_removing_a_lane_removes_its_clips():
    s = remove_lane(base(), "fx")
    with pytest.raises(SequenceError, match="no lane clip"):
        lane_clip_start(s, "e1")


def test_lane_operations_refuse_unknown_or_invalid_lanes():
    with pytest.raises(SequenceError, match="no lane"):
        remove_lane(base(), "nope")
    with pytest.raises(SequenceError, match="no lane"):
        rename_lane(base(), "nope", "x")
    with pytest.raises(SequenceError, match="name"):
        rename_lane(base(), "music", "")
    with pytest.raises(SequenceError, match="two lanes"):
        add_lane(base(), Lane("music", "music", "Again"))
    with pytest.raises(SequenceError, match="needs a Lane"):
        add_lane(base(), "music")


def test_a_full_lane_can_be_restored_by_adding_it_back():
    s = base()
    removed = remove_lane(s, "fx")
    assert add_lane(removed, s.lanes[1]) == s


def test_lane_clips_can_be_added_and_removed():
    s = add_lane_clip(base(), "music", lane_clip("m2", 20, offset=100))
    assert lane_clip_start(s, "m2") == 100
    s = remove_lane_clip(s, "m1")
    assert [c.id for c in s.lanes[0].clips] == ["m2"]
    with pytest.raises(SequenceError, match="no lane clip"):
        remove_lane_clip(s, "m1")


def test_adding_an_overlapping_lane_clip_is_refused():
    with pytest.raises(SequenceError, match="would overlap"):
        add_lane_clip(base(), "music", lane_clip("m2", 20, offset=99))
    with pytest.raises(SequenceError, match="no lane"):
        add_lane_clip(base(), "nope", lane_clip("m2"))
    with pytest.raises(SequenceError, match="needs a LaneClip"):
        add_lane_clip(base(), "music", clip("m2"))


def test_a_lane_clip_can_be_reanchored_and_moved():
    s = move_lane_clip(base(), "e1", "C", -2)
    assert lane_clip_start(s, "e1") == 94
    s = move_lane_clip(s, "e1", None, 7)
    assert lane_clip_start(s, "e1") == 7
    assert s.lanes[1].clips[0].anchor_id is None


def test_moving_a_lane_clip_somewhere_invalid_is_refused():
    with pytest.raises(SequenceError, match="not a clip on the primary storyline"):
        move_lane_clip(base(), "e1", "e1", 0)
    with pytest.raises(SequenceError, match="before the sequence begins"):
        move_lane_clip(base(), "e1", "A", -1)
    with_second = add_lane_clip(base(), "music", lane_clip("m2", 10, offset=100))
    with pytest.raises(SequenceError, match="would overlap"):
        move_lane_clip(with_second, "m2", None, 95)


def test_a_lane_clip_can_be_bumped_to_another_lane():
    s = add_lane(base(), Lane("fx2", "effects", "Effects 2"))
    after = relane_lane_clip(s, "e1", "fx2")
    assert after.lanes[1].clips == ()
    assert after.lanes[2].clips == s.lanes[1].clips  # anchor, offset and the rest kept
    assert lane_clip_start(after, "e1") == 53


def test_relaning_a_clip_into_its_own_lane_changes_nothing():
    assert relane_lane_clip(base(), "e1", "fx") == base()


def test_relaning_into_an_occupied_stretch_is_refused():
    with pytest.raises(SequenceError, match="would overlap"):
        relane_lane_clip(base(), "e1", "music")  # m1 covers 0-100
    with pytest.raises(SequenceError, match="no lane 'nope'"):
        relane_lane_clip(base(), "e1", "nope")
    with pytest.raises(SequenceError, match="no lane clip"):
        relane_lane_clip(base(), "A", "fx")


def test_lanes_can_be_reordered():
    s = add_lane(base(), Lane("dlg", "dialogue", "Dialogue"))
    assert [l.id for l in reorder_lane(s, "dlg", 0).lanes] == ["dlg", "music", "fx"]
    assert [l.id for l in reorder_lane(s, "music", 2).lanes] == ["fx", "dlg", "music"]
    assert reorder_lane(s, "fx", 1) == s
    for index in (-1, 3, "0"):
        with pytest.raises(SequenceError):
            reorder_lane(s, "dlg", index)
    with pytest.raises(SequenceError, match="no lane"):
        reorder_lane(s, "nope", 0)


def test_trimming_a_lane_clip_keeps_its_start():
    s = trim_lane_clip(base(), "e1", 4, 8)
    assert s.lanes[1].clips[0].length == 4
    assert lane_clip_start(s, "e1") == 53


def test_trimming_a_lane_clip_shorter_than_its_fades_is_refused():
    s = set_lane_clip_fades(base(), "m1", 30, 30)
    with pytest.raises(SequenceError, match="shorten the fades"):
        trim_lane_clip(s, "m1", 0, 50)
    with pytest.raises(SequenceError, match="half-open"):
        trim_lane_clip(base(), "m1", 10, 10)


def test_lengthening_a_lane_clip_into_its_neighbour_is_refused():
    s = add_lane_clip(base(), "music", lane_clip("m2", 10, offset=100))
    with pytest.raises(SequenceError, match="would overlap"):
        trim_lane_clip(s, "m1", 0, 101)


def test_lane_clip_gain_fades_and_mute_are_set():
    s = set_lane_clip_gain(base(), "m1", -12)
    s = set_lane_clip_fades(s, "m1", 24, 48)
    s = set_lane_clip_mute(s, "m1", True)
    m1 = s.lanes[0].clips[0]
    assert (m1.gain_db, m1.fade_in, m1.fade_out, m1.mute) == (-12.0, 24, 48, True)
    with pytest.raises(SequenceError, match="shorten the fades"):
        set_lane_clip_fades(base(), "m1", 60, 41)
    with pytest.raises(SequenceError):
        set_lane_clip_gain(base(), "m1", math.nan)
    with pytest.raises(SequenceError):
        set_lane_clip_mute(base(), "m1", 0)


# --- serialisation -----------------------------------------------------------


def rich():
    return Sequence(
        rate=NTSC,
        canvas=Canvas("9:16", "cover", "4K"),
        primary=(
            Clip("a", (Take("v1", 0, 48), Take("v2", 5, 100)), active=1, mute=True, gain_db=-3.5),
            clip("b", 24),
        ),
        lanes=(
            lane("m", lane_clip("x", 200, gain_db=-9, fade_in=12, fade_out=24)),
            lane("d", lane_clip("y", 20, anchor_id="b", offset=-5, mute=True), kind="dialogue", name="Lines"),
            lane("v", kind="video", name="B-roll"),
        ),
    )


def test_a_sequence_serialises_to_a_versioned_json_safe_dict():
    data = Sequence(primary=(clip("a", 2),), lanes=(lane("m", lane_clip("x", 3)),)).to_dict()
    assert data == {
        "version": 2,
        "rate": {"num": 24, "den": 1},
        "canvas": {"aspect_ratio": "16:9", "fit": "contain", "resolution": "720p"},
        "primary": [{"id": "a", "takes": [{"media_id": "v1", "source_in": 0, "source_out": 2}],
                     "active": 0, "mute": False, "gain_db": 0.0,
                     "scene": "", "transition": "cut", "transition_frames": 0, "story_shot": ""}],
        "lanes": [{"id": "m", "kind": "music", "name": "m", "clips": [{
            "id": "x", "media_id": "song", "source_in": 0, "source_out": 3, "anchor_id": None, "offset": 0,
            "gain_db": 0.0, "fade_in": 0, "fade_out": 0, "mute": False}]}],
    }


@pytest.mark.parametrize("make", [Sequence, base, rich])
def test_a_sequence_round_trips_through_json_exactly(make):
    s = make()
    text = json.dumps(s.to_dict(), allow_nan=False)
    assert Sequence.from_dict(json.loads(text)) == s
    assert Sequence.from_dict(json.loads(text)).to_dict() == s.to_dict()


def _with(data, path, value, delete=False):
    data = json.loads(json.dumps(data))
    target = data
    for key in path[:-1]:
        target = target[key]
    if delete:
        del target[path[-1]]
    else:
        target[path[-1]] = value
    return data


@pytest.mark.parametrize("path,value,delete,message", [
    (("version",), 1, False, "version 1 is not supported"),
    (("version",), "2", False, "version"),
    (("version",), None, True, "missing version"),
    (("rate",), {"num": 24}, False, "rate is missing den"),
    (("rate", "num"), 0, False, "rate: frame rate"),
    (("canvas", "fit"), "fill", False, "canvas: fit"),
    (("canvas", "extra"), 1, False, "canvas has unexpected field"),
    (("primary",), {}, False, "primary must be a list"),
    (("primary", 0), [], False, r"primary\[0\] must be an object"),
    (("primary", 0, "takes"), [], False, r"primary\[0\]: clip 'a' needs at least one take"),
    (("primary", 0, "takes", 0, "source_in"), 1.5, False, r"primary\[0\]\.takes\[0\]\.source_in must be a whole number"),
    (("primary", 0, "takes", 0, "source_out"), 0, False, r"primary\[0\]\.takes\[0\]: take"),
    (("primary", 0, "active"), 9, False, "active take 9"),
    (("primary", 0, "mute"), "false", False, r"primary\[0\]\.mute must be true or false"),
    (("primary", 0, "gain_db"), None, False, "gain_db must be a finite number"),
    (("primary", 0, "id"), None, True, r"primary\[0\] is missing id"),
    (("primary", 1, "id"), "a", False, "appears twice"),
    (("lanes", 0, "kind"), "sfx", False, r"lanes\[0\]: lane 'm' kind"),
    (("lanes", 0, "clips", 0, "anchor_id"), 5, False, r"lanes\[0\]\.clips\[0\]\.anchor_id"),
    (("lanes", 0, "clips", 0, "offset"), "0", False, r"lanes\[0\]\.clips\[0\]\.offset"),
    (("lanes", 0, "clips", 0, "fade_in"), 500, False, "shorten the fades"),
    (("lanes", 1, "clips", 0, "anchor_id"), "zzz", False, "not a clip on the primary storyline"),
    (("lanes", 1, "clips", 0, "offset"), -1000, False, "before the sequence begins"),
])
def test_from_dict_rejects_malformed_input_with_a_message_naming_the_place(path, value, delete, message):
    data = _with(rich().to_dict(), path, value, delete)
    with pytest.raises(SequenceError, match=message):
        Sequence.from_dict(data)


@pytest.mark.parametrize("data", [None, [], "sequence", 2])
def test_from_dict_rejects_anything_that_is_not_an_object(data):
    with pytest.raises(SequenceError, match="must be an object"):
        Sequence.from_dict(data)


def test_from_dict_points_a_legacy_cut_at_from_legacy_cut():
    with pytest.raises(SequenceError, match="from_legacy_cut"):
        Sequence.from_dict({"clips": [], "aspect_ratio": "16:9"})


_JUNK = [None, True, -1, 0, 1, 2.5, math.nan, "", "x", "a", [], [{}], {}, {"id": "q"}]


def _paths(value, prefix=()):
    yield prefix
    if isinstance(value, dict):
        for key, child in value.items():
            yield from _paths(child, prefix + (key,))
    elif isinstance(value, list):
        for index, child in enumerate(value):
            yield from _paths(child, prefix + (index,))


def test_from_dict_never_fails_with_anything_but_sequence_error():
    rng = random.Random(20261202)
    original = rich().to_dict()
    paths = [p for p in _paths(original) if p]
    accepted = 0
    for _ in range(3000):
        data = json.loads(json.dumps(original))
        for _ in range(rng.randint(1, 3)):
            path = rng.choice(paths)
            try:
                target = data
                for key in path[:-1]:
                    target = target[key]
                if rng.random() < 0.2 and isinstance(target, dict):
                    del target[path[-1]]
                else:
                    target[path[-1]] = rng.choice(_JUNK)
            except (KeyError, IndexError, TypeError):
                continue  # an earlier mutation removed this path
        try:
            Sequence.from_dict(data)
            accepted += 1
        except SequenceError as exc:
            assert str(exc)
    assert accepted < 3000  # the mutations do hit invalid input


# --- apply -------------------------------------------------------------------


def _commands():
    """Each op, a command for it on `base()`, and the direct call it equals."""
    new_clip = clip("N", 12)
    new_lane = Lane("dlg", "dialogue", "Dialogue", (lane_clip("d1", 5),))
    new_lane_clip = lane_clip("m2", 10, offset=100)
    return [
        ({"op": "insert_clip", "index": 1, "clip": Sequence(primary=(new_clip,)).to_dict()["primary"][0]},
         lambda s: insert_clip(s, 1, new_clip)),
        ({"op": "remove_clip", "clip_id": "B"}, lambda s: remove_clip(s, "B")),
        ({"op": "move_clip", "clip_id": "C", "index": 0}, lambda s: move_clip(s, "C", 0)),
        ({"op": "trim_clip", "clip_id": "A", "source_in": 12, "source_out": 40},
         lambda s: trim_clip(s, "A", 12, 40)),
        ({"op": "split_clip", "clip_id": "B", "frame": 60, "new_id": "B2"},
         lambda s: split_clip(s, "B", 60, new_id="B2")),
        ({"op": "add_take", "clip_id": "A", "take": {"media_id": "alt", "source_in": 0, "source_out": 10}},
         lambda s: add_take(s, "A", Take("alt", 0, 10))),
        ({"op": "select_take", "clip_id": "T", "index": 1}, lambda s: select_take(s, "T", 1)),
        ({"op": "remove_take", "clip_id": "T", "index": 0}, lambda s: remove_take(s, "T", 0)),
        ({"op": "set_clip_mute", "clip_id": "A", "mute": True}, lambda s: set_clip_mute(s, "A", True)),
        ({"op": "set_clip_gain", "clip_id": "A", "gain_db": -4.5}, lambda s: set_clip_gain(s, "A", -4.5)),
        ({"op": "set_clip_scene", "clip_id": "B", "scene": "The tea stall"}, lambda s: set_clip_scene(s, "B", "The tea stall")),
        ({"op": "set_clip_story_shot", "clip_id": "B", "shot_id": "s-2"}, lambda s: set_clip_story_shot(s, "B", "s-2")),
        ({"op": "set_clip_transition", "clip_id": "B", "transition": "dissolve", "frames": 12},
         lambda s: set_clip_transition(s, "B", "dissolve", 12)),
        ({"op": "set_canvas", "aspect_ratio": "1:1", "fit": "cover", "resolution": "480p"},
         lambda s: set_canvas(s, "1:1", "cover", "480p")),
        ({"op": "add_lane", "lane": Sequence(lanes=(new_lane,)).to_dict()["lanes"][0]},
         lambda s: add_lane(s, new_lane)),
        ({"op": "remove_lane", "lane_id": "fx"}, lambda s: remove_lane(s, "fx")),
        ({"op": "rename_lane", "lane_id": "fx", "name": "Foley"}, lambda s: rename_lane(s, "fx", "Foley")),
        ({"op": "add_lane_clip", "lane_id": "music", "clip": Sequence(lanes=(lane("t", new_lane_clip),)).to_dict()["lanes"][0]["clips"][0]},
         lambda s: add_lane_clip(s, "music", new_lane_clip)),
        ({"op": "move_lane_clip", "lane_clip_id": "e1", "anchor_id": None, "offset": 3},
         lambda s: move_lane_clip(s, "e1", None, 3)),
        ({"op": "trim_lane_clip", "lane_clip_id": "m1", "source_in": 2, "source_out": 50},
         lambda s: trim_lane_clip(s, "m1", 2, 50)),
        ({"op": "remove_lane_clip", "lane_clip_id": "e1"}, lambda s: remove_lane_clip(s, "e1")),
        ({"op": "set_lane_clip_gain", "lane_clip_id": "m1", "gain_db": -10},
         lambda s: set_lane_clip_gain(s, "m1", -10)),
        ({"op": "set_lane_clip_fades", "lane_clip_id": "m1", "fade_in": 5, "fade_out": 6},
         lambda s: set_lane_clip_fades(s, "m1", 5, 6)),
        ({"op": "set_lane_clip_mute", "lane_clip_id": "m1", "mute": True},
         lambda s: set_lane_clip_mute(s, "m1", True)),
        ({"op": "relane_lane_clip", "lane_clip_id": "e1", "lane_id": "spare"},
         lambda s: relane_lane_clip(s, "e1", "spare")),
        ({"op": "reorder_lane", "lane_id": "spare", "index": 0}, lambda s: reorder_lane(s, "spare", 0)),
    ]


def command_base():
    s = add_lane(base(), Lane("spare", "effects", "Spare"))
    return insert_clip(s, 3, Clip("T", (Take("t0", 0, 10), Take("t1", 0, 20))))


def test_every_operation_is_reachable_through_apply():
    assert sorted(c["op"] for c, _ in _commands()) == sorted(COMMAND_OPS)


@pytest.mark.parametrize("command,direct", _commands(), ids=lambda v: v["op"] if isinstance(v, dict) else "")
def test_apply_does_exactly_what_the_function_does(command, direct):
    s = command_base()
    result = apply(s, command)
    assert result == direct(s)
    assert result != s
    assert s == command_base()


@pytest.mark.parametrize("command,_", _commands(), ids=lambda v: v["op"] if isinstance(v, dict) else "")
def test_apply_refuses_a_command_with_a_missing_field(command, _):
    for name in command:
        if name == "op":
            continue
        broken = {k: v for k, v in command.items() if k != name}
        with pytest.raises(SequenceError, match=f"missing {name}"):
            apply(command_base(), broken)


@pytest.mark.parametrize("command,_", _commands(), ids=lambda v: v["op"] if isinstance(v, dict) else "")
def test_apply_refuses_a_command_with_an_extra_field(command, _):
    with pytest.raises(SequenceError, match="unexpected field"):
        apply(command_base(), {**command, "ripple": False})


@pytest.mark.parametrize("command,_", _commands(), ids=lambda v: v["op"] if isinstance(v, dict) else "")
def test_apply_refuses_a_command_with_an_ill_typed_field(command, _):
    for name in command:
        if name == "op":
            continue
        for junk in ([], object()):
            with pytest.raises(SequenceError, match=f"{command['op']}"):
                apply(command_base(), {**command, name: junk})


@pytest.mark.parametrize("command", [
    {"op": "explode"},
    {"op": "__class__"},
    {"op": "to_dict"},
    {"op": None},
    {"op": ["trim_clip"]},
    {"clip_id": "A"},
])
def test_apply_refuses_unknown_ops(command):
    with pytest.raises(SequenceError, match="unknown op"):
        apply(base(), command)


def test_apply_refuses_a_command_that_is_not_an_object():
    with pytest.raises(SequenceError, match="must be an object"):
        apply(base(), [("op", "remove_clip")])
    with pytest.raises(SequenceError, match="needs a Sequence"):
        apply(base().to_dict(), {"op": "remove_clip", "clip_id": "A"})


def test_apply_reports_an_invalid_edit_under_its_op_name():
    with pytest.raises(SequenceError, match="^remove_clip: there is no clip 'Z'"):
        apply(base(), {"op": "remove_clip", "clip_id": "Z"})
    with pytest.raises(SequenceError, match="^split_clip: cannot split"):
        apply(base(), {"op": "split_clip", "clip_id": "B", "frame": 48, "new_id": "B2"})


def test_a_split_command_must_name_the_new_clip_so_replays_are_deterministic():
    with pytest.raises(SequenceError, match="missing new_id"):
        apply(base(), {"op": "split_clip", "clip_id": "B", "frame": 60})
    command = {"op": "split_clip", "clip_id": "B", "frame": 60, "new_id": "B2"}
    assert apply(base(), command) == apply(base(), command)


def test_bools_are_not_accepted_as_frame_counts():
    with pytest.raises(SequenceError, match="whole number"):
        apply(base(), {"op": "move_clip", "clip_id": "A", "index": True})


# --- validation against media ------------------------------------------------


def media():
    return {
        "v1": MediaInfo(2.0, "video"), "v2": MediaInfo(3.0, "video"), "v3": MediaInfo(1.0, "video"),
        "song": MediaInfo(10.0, "audio"), "door": MediaInfo(1.0, "audio"),
    }


def test_a_sequence_that_fits_its_media_has_no_problems():
    assert validate(base(), media()) == []
    assert validate(Sequence(), {}) == []


def test_validate_reports_unknown_media():
    library = media()
    del library["v2"], library["door"]
    problems = validate(base(), library)
    assert len(problems) == 2
    assert "clip 'B' take 1 uses media 'v2'" in problems[0]
    assert "lane clip 'e1'" in problems[1] and "'door'" in problems[1]


def test_validate_allows_the_legacy_tolerance_past_the_source_in_frames():
    # 2.0 s + 0.05 s at 24 fps = 49.2 frames -> 49 allowed, 50 not.
    s = Sequence(primary=(clip("a", 49),))
    assert validate(s, {"v1": MediaInfo(2.0, "video")}) == []
    problems = validate(Sequence(primary=(clip("a", 50),)), {"v1": MediaInfo(2.0, "video")})
    assert len(problems) == 1 and "frame 50" in problems[0] and "only 2.000s long" in problems[0]


def test_validate_applies_the_tolerance_at_ntsc_rates():
    # 2.0 s + 0.05 s at 30000/1001 = 61.44 frames -> 61 allowed, 62 not.
    library = {"v1": MediaInfo(2.0, "video")}
    assert validate(Sequence(rate=NTSC, primary=(clip("a", 61),)), library) == []
    assert len(validate(Sequence(rate=NTSC, primary=(clip("a", 62),)), library)) == 1


def test_a_cut_the_legacy_validator_accepted_still_validates_after_conversion():
    rng = random.Random(7)
    for _ in range(500):
        rate = rng.choice([FrameRate(24, 1), NTSC, FrameRate(25, 1)])
        duration_s = rng.uniform(0.1, 30)
        end = rng.uniform(0.01, duration_s + 0.05)
        start = rng.uniform(0, end * 0.99)
        s = from_legacy_cut({"clips": [{"id": "a", "video_id": "v", "start": start, "end": end}]}, rate)
        assert validate(s, {"v": MediaInfo(duration_s, "video")}) == []


def test_validate_refuses_audio_on_the_primary_storyline():
    library = {**media(), "v1": MediaInfo(2.0, "audio")}
    assert validate(base(), library) == ["clip 'A' take 1 uses audio media 'v1'; the primary storyline holds only video"]


def test_validate_checks_every_take_of_an_audition():
    s = Sequence(primary=(Clip("a", (Take("v1", 0, 10), Take("missing", 0, 10))),))
    assert validate(s, media()) == ["clip 'a' take 2 uses media 'missing', which is not in the project"]


def test_a_video_lane_must_hold_video_media():
    s = Sequence(lanes=(lane("b", lane_clip("x", 24, media="song"), kind="video", name="B-roll"),))
    assert validate(s, media()) == ["lane clip 'x' in 'B-roll' uses audio media 'song'; a video lane holds only video"]
    assert validate(Sequence(lanes=(lane("b", lane_clip("x", 24, media="v1"), kind="video"),)), media()) == []


@pytest.mark.parametrize("kind", ["music", "dialogue", "effects"])
def test_audio_lanes_accept_a_video_files_soundtrack(kind):
    s = Sequence(lanes=(lane("a", lane_clip("x", 24, media="v1"), kind=kind),))
    assert validate(s, media()) == []


def test_validate_checks_lane_clips_against_their_source():
    s = Sequence(lanes=(lane("m", lane_clip("x", 300)),))  # 12.5 s of a 10 s song
    problems = validate(s, media())
    assert len(problems) == 1 and "lane clip 'x'" in problems[0]


def test_media_info_rejects_nonsense():
    for bad in (dict(duration_s=-1, kind="video"), dict(duration_s=math.nan, kind="video"),
                dict(duration_s=1, kind="image"), dict(duration_s="1", kind="video")):
        with pytest.raises(SequenceError):
            MediaInfo(**bad)


# --- legacy cuts -------------------------------------------------------------


def test_a_legacy_cut_converts_clip_by_clip():
    payload = {
        "clips": [
            {"id": "c1", "video_id": "v1", "start": 0.5, "end": 2.0, "mute": False},
            {"id": "c2", "video_id": "v2", "start": 0, "end": 1.25, "mute": True},
        ],
        "aspect_ratio": "9:16", "fit": "cover", "resolution": "1080p",
    }
    s = from_legacy_cut(payload)
    assert s == Sequence(
        rate=FrameRate(24, 1),
        canvas=Canvas("9:16", "cover", "1080p"),
        primary=(Clip("c1", (Take("v1", 12, 48),)), Clip("c2", (Take("v2", 0, 30),), mute=True)),
    )


def test_an_empty_legacy_cut_becomes_an_empty_sequence():
    assert from_legacy_cut({"clips": [], "aspect_ratio": "16:9"}) == Sequence()


def test_an_old_legacy_cut_gets_its_defaults_and_stable_ids():
    payload = {"clips": [{"video_id": "v1", "end": 1.0}, {"video_id": "v2", "end": 2.0}], "aspect_ratio": "1:1"}
    s = from_legacy_cut(payload)
    assert ids(s) == ["legacy-0", "legacy-1"]
    assert s.primary[0] == Clip("legacy-0", (Take("v1", 0, 24),))
    assert s.canvas == Canvas("1:1", "contain", "720p")
    assert from_legacy_cut(payload) == s


def test_a_legacy_cut_without_an_aspect_ratio_is_landscape():
    assert from_legacy_cut({"clips": []}).canvas == Canvas()


def test_a_legacy_clip_shorter_than_a_frame_becomes_one_frame():
    s = from_legacy_cut({"clips": [{"id": "a", "video_id": "v", "start": 1.0, "end": 1.01}]})
    assert s.primary[0].take == Take("v", 24, 25)


def test_unknown_legacy_fields_are_ignored():
    s = from_legacy_cut({"clips": [{"id": "a", "video_id": "v", "end": 1, "note": "x"}], "title": "Cut 3"})
    assert ids(s) == ["a"]


@pytest.mark.parametrize("payload,message", [
    (None, "must be an object"),
    ({}, "'clips' list"),
    ({"clips": {}}, "clips must be a list"),
    ({"clips": ["c1"]}, r"clips\[0\] must be an object"),
    ({"clips": [{"id": "a", "end": 1}]}, r"clips\[0\] is missing video_id"),
    ({"clips": [{"id": "a", "video_id": "v"}]}, r"clips\[0\] is missing end"),
    ({"clips": [{"id": "a", "video_id": "v", "start": 2, "end": 1}]}, "not after its start"),
    ({"clips": [{"id": "a", "video_id": "v", "start": -1, "end": 1}]}, "non-negative"),
    ({"clips": [{"id": "a", "video_id": "v", "end": "1"}]}, r"clips\[0\]\.end"),
    ({"clips": [{"id": "a", "video_id": "v", "end": math.inf}]}, r"clips\[0\]\.end"),
    ({"clips": [{"id": "a", "video_id": "v", "end": 1, "mute": "no"}]}, r"clips\[0\]\.mute"),
    ({"clips": [{"id": 7, "video_id": "v", "end": 1}]}, r"clips\[0\]\.id"),
    ({"clips": [{"id": "a", "video_id": "", "end": 1}]}, r"clips\[0\]\.video_id"),
    ({"clips": [{"id": "a", "video_id": "v", "end": 1}, {"id": "a", "video_id": "v", "end": 1}]}, "appears twice"),
    ({"clips": [], "aspect_ratio": "4:3"}, "cut: aspect_ratio"),
    ({"clips": [], "resolution": "8K"}, "cut: resolution"),
])
def test_a_malformed_legacy_cut_is_refused_with_a_reason(payload, message):
    with pytest.raises(SequenceError, match=message):
        from_legacy_cut(payload)


def test_to_legacy_cut_writes_active_takes_in_seconds_and_drops_lanes():
    s = rich()
    legacy = to_legacy_cut(s)
    assert legacy == {
        "clips": [
            {"id": "a", "video_id": "v2", "start": NTSC.to_seconds(5), "end": NTSC.to_seconds(100), "mute": True},
            {"id": "b", "video_id": "v1", "start": 0.0, "end": NTSC.to_seconds(24), "mute": False},
        ],
        "aspect_ratio": "9:16", "fit": "cover", "resolution": "4K",
    }
    assert all(isinstance(c["start"], float) and isinstance(c["end"], float) for c in legacy["clips"])
    json.dumps(legacy, allow_nan=False)


def _random_simple_sequence(rng, rate):
    primary = []
    for index in range(rng.randint(0, 12)):
        source_in = rng.choice([0, rng.randint(0, 10**5)])
        length = rng.choice([1, 2, rng.randint(1, 10**4)])
        primary.append(Clip(f"c{index}", (Take(rng.choice(["v1", "v2", "v3"]), source_in, source_in + length),),
                            mute=rng.random() < 0.3))
    canvas = Canvas(rng.choice(("16:9", "9:16", "1:1")), rng.choice(("contain", "cover")),
                    rng.choice(("480p", "720p", "1080p", "1440p", "4K")))
    return Sequence(rate=rate, canvas=canvas, primary=tuple(primary))


@pytest.mark.parametrize("rate", [FrameRate(24, 1), NTSC])
def test_a_lane_free_single_take_sequence_survives_the_legacy_round_trip(rate):
    rng = random.Random(1234)
    for _ in range(300):
        s = _random_simple_sequence(rng, rate)
        assert from_legacy_cut(to_legacy_cut(s), rate) == s


@pytest.mark.parametrize("rate", [FrameRate(24, 1), NTSC])
def test_legacy_quantisation_happens_once_and_then_is_stable(rate):
    rng = random.Random(99)
    for _ in range(300):
        clips = []
        for index in range(rng.randint(1, 8)):
            start = rng.choice([0, rng.uniform(0, 60)])
            clips.append({"id": f"c{index}", "video_id": "v", "start": start,
                          "end": start + rng.choice([0.001, rng.uniform(0.01, 20)]), "mute": rng.random() < 0.5})
        once = from_legacy_cut({"clips": clips, "aspect_ratio": "16:9"}, rate)
        assert from_legacy_cut(to_legacy_cut(once), rate) == once


def test_the_module_imports_nothing_outside_the_standard_library():
    import ast
    import sys
    from pathlib import Path

    import moviecrew.sequence as module

    tree = ast.parse(Path(module.__file__).read_text())
    names = {alias.name.split(".")[0] for node in ast.walk(tree) if isinstance(node, ast.Import) for alias in node.names}
    names |= {node.module.split(".")[0] for node in ast.walk(tree) if isinstance(node, ast.ImportFrom) and node.module}
    assert names <= set(sys.stdlib_module_names) | {"__future__"}


def test_scene_markers_and_transitions_round_trip_and_old_clips_still_load():
    s = set_clip_transition(set_clip_scene(base(), "B", "  Rain  "), "C", "fade", 6)
    assert s.primary[1].scene == "Rain" and s.primary[2].transition == "fade"
    assert Sequence.from_dict(s.to_dict()) == s
    old = s.to_dict()
    for item in old["primary"]:
        for key in ("scene", "transition", "transition_frames", "story_shot"):
            del item[key]
    assert Sequence.from_dict(old) == base()


@pytest.mark.parametrize("kind,frames", [("cut", 4), ("dissolve", 0), ("fade", TRANSITION_MAX_FRAMES + 1), ("wipe", 4)])
def test_a_transition_needs_a_known_kind_and_a_sensible_length(kind, frames):
    with pytest.raises(SequenceError):
        set_clip_transition(base(), "B", kind, frames)


def test_a_scene_name_has_a_limit():
    with pytest.raises(SequenceError):
        set_clip_scene(base(), "B", "x" * 81)


def test_transition_spans_fit_the_clips_and_a_first_dissolve_fades_up():
    s = set_clip_transition(base(), "A", "dissolve", 8)
    s = set_clip_transition(s, "C", "fade", 200)
    spans = transition_spans(s)
    assert spans[0] == {"fade_in": 8, "fade_out": 0, "dissolve": 0}
    assert spans[1]["fade_out"] == min(200, s.primary[1].length)
    assert spans[2]["fade_in"] == min(200, s.primary[2].length)
    s = set_clip_transition(s, "B", "dissolve", 5)
    assert transition_spans(s)[1]["dissolve"] == 5


def test_a_blade_leaves_the_scene_and_transition_on_the_first_half():
    s = set_clip_transition(set_clip_scene(base(), "B", "Rain"), "B", "fade", 4)
    start = clip_start(s, "B")
    cut = split_clip(s, "B", start + 5, "B2")
    assert cut.primary[1].scene == "Rain" and cut.primary[1].transition == "fade"
    assert cut.primary[2].scene == "" and cut.primary[2].transition == "cut"
