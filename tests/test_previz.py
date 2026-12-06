"""Tests for background previz rendering.

The first part never needs Blender: job construction, Blender discovery
against a fake filesystem, the command line, and failure handling with a fake
runner. The second part runs the real Blender (skipped when it is not
installed) and checks the result by looking at the pixels: the stand-in
figure has a yellow face plate, a magenta back plate, a red left arm (+X) and
a blue right arm (-X), so which side the camera is on is measurable.
"""

from __future__ import annotations

import colorsys
import json
import logging
import shutil
import subprocess
import sys
from fractions import Fraction
from pathlib import Path

import pytest

from moviecrew import previz
from moviecrew.blocking import CameraBlocking, Keyframe, block_camera
from moviecrew.previz import (
    BLENDER_ENV,
    SCENE_SCRIPT,
    PrevizError,
    blender_command,
    find_blender,
    previz_job,
    render_previz,
)


def _blocking(**overrides) -> CameraBlocking:
    kw = dict(duration_s=1, azimuth_deg=45, elevation_deg=10)
    kw.update(overrides)
    return block_camera("dolly_in", **kw)


# ---------------------------------------------------------------------- #
# The job                                                                 #
# ---------------------------------------------------------------------- #


def test_job_carries_the_blocking_as_numbers():
    blocking = _blocking()
    job = previz_job(blocking, 854, 480, output_path="/tmp/out.mp4")
    assert job["version"] == previz.JOB_VERSION
    assert (job["width"], job["height"], job["fps"]) == (854, 480, 24)
    assert (job["frame_start"], job["frame_end"]) == (1, 24)
    assert job["output_path"] == "/tmp/out.mp4"
    assert [k["frame"] for k in job["keyframes"]] == [1, 24]
    for keyframe, source in zip(job["keyframes"], blocking.keyframes):
        assert keyframe["location"] == list(source.location)
        assert keyframe["rotation_euler"] == list(source.rotation_euler)
        assert keyframe["focal_length_mm"] == source.focal_length_mm
    assert json.loads(json.dumps(job)) == job


def test_job_carries_no_words_from_the_caller():
    blocking = _blocking(shot_id="; rm -rf / #")
    blocking.notes.append("$(touch pwned)")
    assert "rm -rf" not in json.dumps(previz_job(blocking, 64, 64))


@pytest.mark.parametrize(
    "width,height",
    [(853, 480), (854, 481), (8, 480), (854, 4000), (854.0, 480), (True, 480), ("854", 480)],
)
def test_job_refuses_bad_sizes(width, height):
    with pytest.raises(ValueError):
        previz_job(_blocking(), width, height)


@pytest.mark.parametrize("field", ["location", "rotation_euler"])
@pytest.mark.parametrize("bad", [float("nan"), float("inf"), "1.0", None])
def test_job_refuses_non_finite_camera_numbers(field, bad):
    blocking = _blocking()
    keyframe = blocking.keyframes[0]
    setattr(keyframe, field, (bad, 0.0, 0.0))
    with pytest.raises(ValueError):
        previz_job(blocking, 64, 64)


def test_job_refuses_out_of_range_frames_and_rates():
    blocking = _blocking()
    blocking.keyframes[1] = Keyframe(999, (0.0, 0.0, 1.0), (0.0, 0.0, 0.0), 50.0)
    with pytest.raises(ValueError, match="frame"):
        previz_job(blocking, 64, 64)
    with pytest.raises(ValueError, match="fps"):
        previz_job(_blocking(fps=0), 64, 64)
    with pytest.raises(ValueError, match="frame_end"):
        previz_job(_blocking(duration_s=10_000), 64, 64)
    blocking = _blocking()
    blocking.keyframes[0].focal_length_mm = 0.0
    with pytest.raises(ValueError, match="focal"):
        previz_job(blocking, 64, 64)


# ---------------------------------------------------------------------- #
# Finding Blender                                                         #
# ---------------------------------------------------------------------- #


def _finder(files=(), env=None, on_path=None, platform="darwin"):
    """find_blender against a fake filesystem of executable `files`."""
    files = set(files)

    def glob(pattern):
        import fnmatch
        return [f for f in files if fnmatch.fnmatch(f, pattern)]

    return find_blender(
        env=env or {},
        which=lambda name: on_path,
        platform=platform,
        is_executable=lambda path: path in files,
        glob=glob,
        expanduser=lambda path: path.replace("~", "/home/me"),
    )


def test_environment_variable_wins_over_everything():
    found = _finder(files={"/opt/mine/blender", "/Applications/Blender.app/Contents/MacOS/Blender"},
                    env={BLENDER_ENV: "/opt/mine/blender"}, on_path="/usr/bin/blender")
    assert found == "/opt/mine/blender"


def test_a_wrong_environment_variable_means_no_blender_not_another_one():
    found = _finder(files={"/Applications/Blender.app/Contents/MacOS/Blender"},
                    env={BLENDER_ENV: "/nowhere/blender"}, on_path="/usr/bin/blender")
    assert found is None


def test_path_comes_before_install_locations():
    found = _finder(files={"/Applications/Blender.app/Contents/MacOS/Blender"}, on_path="/usr/local/bin/blender")
    assert found == "/usr/local/bin/blender"


def test_macos_install_locations():
    assert _finder(files={"/Applications/Blender.app/Contents/MacOS/Blender"}) == \
        "/Applications/Blender.app/Contents/MacOS/Blender"
    assert _finder(files={"/home/me/Applications/Blender.app/Contents/MacOS/Blender"}) == \
        "/home/me/Applications/Blender.app/Contents/MacOS/Blender"


def test_windows_takes_the_newest_install():
    files = {
        r"C:\Program Files\Blender Foundation\Blender 4.9\blender.exe",
        r"C:\Program Files\Blender Foundation\Blender 4.10\blender.exe",
        r"C:\Program Files\Blender Foundation\Blender 3.6\blender.exe",
    }
    assert _finder(files=files, platform="win32") == r"C:\Program Files\Blender Foundation\Blender 4.10\blender.exe"


def test_linux_install_locations():
    assert _finder(files={"/snap/bin/blender"}, platform="linux") == "/snap/bin/blender"
    assert _finder(files={"/opt/blender-5.2.1-linux-x64/blender"}, platform="linux") == \
        "/opt/blender-5.2.1-linux-x64/blender"


def test_no_blender_anywhere_is_none():
    for platform in ("darwin", "win32", "linux"):
        assert _finder(platform=platform) is None


# ---------------------------------------------------------------------- #
# Running it, with a fake runner                                          #
# ---------------------------------------------------------------------- #


def test_command_is_an_argument_list_with_only_our_files():
    command = blender_command("/opt/blender", "/tmp/x/job.json")
    assert command == ["/opt/blender", "--background", "--factory-startup", "--python-exit-code", "1",
                       "--python", str(SCENE_SCRIPT), "--", "/tmp/x/job.json"]
    assert SCENE_SCRIPT.is_file()


class FakeRunner:
    """Stands in for subprocess.run: records the call, then behaves as told."""

    def __init__(self, returncode=0, write=b"mp4 bytes", raise_=None, stdout="", stderr=""):
        self.returncode, self.write, self.raise_ = returncode, write, raise_
        self.stdout, self.stderr = stdout, stderr
        self.calls = []

    def __call__(self, command, **kwargs):
        self.calls.append((command, kwargs))
        job = json.loads(Path(command[-1]).read_text())
        self.job = job
        if self.raise_:
            raise self.raise_
        if self.write:
            Path(job["output_path"]).write_bytes(self.write)
        return subprocess.CompletedProcess(command, self.returncode, self.stdout, self.stderr)


def test_render_moves_the_result_into_place_and_cleans_up(tmp_path):
    runner = FakeRunner()
    out = tmp_path / "media" / "clip.mp4"
    assert render_previz(_blocking(), out, width=64, height=36, blender="/opt/blender", runner=runner) == out
    assert out.read_bytes() == b"mp4 bytes"
    assert list(out.parent.iterdir()) == [out]  # no job file or temp directory left
    (command, kwargs), = runner.calls
    assert isinstance(command, list) and command[0] == "/opt/blender"
    assert "shell" not in kwargs and kwargs["timeout"] == previz.DEFAULT_TIMEOUT_S
    assert (runner.job["width"], runner.job["height"]) == (64, 36)
    # The render happens beside the destination, so the final rename is atomic.
    assert Path(runner.job["output_path"]).parent.parent == out.parent


def test_missing_blender_says_how_to_fix_it(tmp_path, monkeypatch):
    monkeypatch.setattr(previz, "find_blender", lambda: None)
    runner = FakeRunner()
    with pytest.raises(PrevizError, match=BLENDER_ENV) as error:
        render_previz(_blocking(), tmp_path / "x.mp4", width=64, height=36, runner=runner)
    assert "Install Blender" in str(error.value)
    assert not runner.calls


def test_timeout_is_reported_and_logged(tmp_path, caplog):
    runner = FakeRunner(raise_=subprocess.TimeoutExpired(["blender"], 5, output="rendering frame 7", stderr=""))
    with caplog.at_level(logging.ERROR, logger="moviecrew.previz"):
        with pytest.raises(PrevizError, match="longer than 5 seconds"):
            render_previz(_blocking(), tmp_path / "x.mp4", width=64, height=36, blender="b", timeout=5, runner=runner)
    assert "rendering frame 7" in caplog.text
    assert list(tmp_path.iterdir()) == []


def test_failure_keeps_blenders_output_in_the_log_not_the_message(tmp_path, caplog):
    noise = "x" * 10_000 + "Error: Python: Traceback ... KeyError: 'thing'"
    runner = FakeRunner(returncode=1, write=None, stderr=noise)
    out = tmp_path / "x.mp4"
    out.write_bytes(b"previous take")
    with caplog.at_level(logging.ERROR, logger="moviecrew.previz"):
        with pytest.raises(PrevizError) as error:
            render_previz(_blocking(), out, width=64, height=36, blender="b", runner=runner)
    assert str(error.value) == "Blender could not render this previz."
    assert "KeyError: 'thing'" in caplog.text  # the tail is logged ...
    assert len(caplog.text) < 9_000             # ... and only the tail
    assert out.read_bytes() == b"previous take"  # a failure never clobbers a file
    assert list(tmp_path.iterdir()) == [out]


@pytest.mark.parametrize("write", [None, b""])
def test_exit_zero_without_a_file_is_a_failure(tmp_path, write):
    with pytest.raises(PrevizError):
        render_previz(_blocking(), tmp_path / "x.mp4", width=64, height=36, blender="b",
                      runner=FakeRunner(write=write))


def test_blender_that_cannot_start_is_reported(tmp_path):
    with pytest.raises(PrevizError, match="could not be started"):
        render_previz(_blocking(), tmp_path / "x.mp4", width=64, height=36, blender="b",
                      runner=FakeRunner(raise_=PermissionError("denied")))


def test_scene_script_is_not_imported_by_the_package():
    code = "import sys, moviecrew, moviecrew.previz; assert 'moviecrew.previz_scene' not in sys.modules"
    subprocess.run([sys.executable, "-c", code], cwd=Path(__file__).parents[1], check=True)


# ---------------------------------------------------------------------- #
# The real thing: render with Blender and look at the pixels              #
# ---------------------------------------------------------------------- #

BLENDER = find_blender()
needs_blender = pytest.mark.skipif(
    BLENDER is None or not shutil.which("ffmpeg") or not shutil.which("ffprobe"),
    reason="Blender and ffmpeg required (install Blender or set MOVIECREW_BLENDER)",
)

W, H = 480, 270


def _decode(path, width=W, height=H):
    raw = subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-i", str(path), "-f", "rawvideo",
                          "-pix_fmt", "rgb24", "-"], capture_output=True, check=True).stdout
    size = width * height * 3
    assert raw and len(raw) % size == 0
    return [raw[i:i + size] for i in range(0, len(raw), size)]


def _colour(r, g, b):
    """The scene's colour classes, from hue: robust to shading and encoding."""
    h, s, v = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
    if s > 0.5 and v > 0.25:
        if h < 0.05 or h > 0.95:
            return "red"
        if 0.1 < h < 0.2:
            return "yellow"
        if 0.55 < h < 0.72:
            return "blue"
        if 0.78 < h < 0.9:
            return "magenta"
        if 0.25 < h < 0.45:
            return "green"
        return "other"
    if 0.08 < s < 0.35 and v > 0.8 and 0.5 < h < 0.65:
        return "sky"
    return "grey"


class Markers:
    """Pixel count, mean column/row and top/bottom row of each colour class in one frame."""

    def __init__(self, frame, width=W, height=H):
        sums = {}
        self.top, self.bottom = {}, {}
        for i in range(0, len(frame), 3):
            name = _colour(frame[i], frame[i + 1], frame[i + 2])
            pixel = i // 3
            row = pixel // width
            entry = sums.setdefault(name, [0, 0, 0])
            entry[0] += 1
            entry[1] += pixel % width
            entry[2] += row
            self.top.setdefault(name, row)
            self.bottom[name] = row
        self.total = width * height
        self.count = {name: e[0] for name, e in sums.items()}
        self.x = {name: e[1] / e[0] for name, e in sums.items()}
        self.y = {name: e[2] / e[0] for name, e in sums.items()}

    def __getitem__(self, name):
        return self.count.get(name, 0)

    def fraction(self, name):
        return self[name] / self.total


def _render(tmp_path, name, move="static", duration_s=1 / 24, **camera):
    blocking = block_camera(move, duration_s=duration_s, distance_m=4.0, lens_mm=35.0, **camera)
    return render_previz(blocking, tmp_path / f"{name}.mp4", width=W, height=H, blender=BLENDER)


@pytest.fixture(scope="module")
def angles(tmp_path_factory):
    """One single-frame render per angle, decoded and measured."""
    tmp = tmp_path_factory.mktemp("previz")
    shots = {
        "front": dict(azimuth_deg=0, elevation_deg=0),
        "back": dict(azimuth_deg=180, elevation_deg=0),
        "profile_right": dict(azimuth_deg=90, elevation_deg=0),
        "profile_left": dict(azimuth_deg=270, elevation_deg=0),
        "three_quarter_right": dict(azimuth_deg=45, elevation_deg=0),
        "low": dict(azimuth_deg=0, elevation_deg=-20),
        "top_down": dict(azimuth_deg=0, elevation_deg=90),
    }
    measured = {}
    for name, angle in shots.items():
        frames = _decode(_render(tmp, name, **angle))
        assert len(frames) == 1
        measured[name] = Markers(frames[0])
    return measured


# Enough pixels to be a marker rather than noise, at 480x270: the face plate
# is ~300 px from the front, each arm ~1500.
SEEN = 60
UNSEEN = 5


@needs_blender
def test_front_shows_the_face_with_the_left_arm_on_screen_right(angles):
    front = angles["front"]
    assert front["yellow"] > SEEN and front["magenta"] <= UNSEEN
    assert front["red"] > SEEN * 10 and front["blue"] > SEEN * 10
    assert front.x["red"] > W / 2 > front.x["blue"]


@needs_blender
def test_back_hides_the_face_and_swaps_the_arms(angles):
    back = angles["back"]
    assert back["yellow"] <= UNSEEN and back["magenta"] > SEEN * 10
    assert back.x["blue"] > W / 2 > back.x["red"]


@pytest.mark.parametrize(
    "name,near,far,left_to_right",
    [
        # At 90 the subject faces screen-left: face plate, arm, back plate.
        ("profile_right", "red", "blue", ("yellow", "red", "magenta")),
        ("profile_left", "blue", "red", ("magenta", "blue", "yellow")),
    ],
)
@needs_blender
def test_profile_shows_only_the_near_arm(angles, name, near, far, left_to_right):
    profile = angles[name]
    assert profile[near] > SEEN * 10 and profile[far] <= UNSEEN
    columns = [profile.x[colour] for colour in left_to_right]
    assert columns == sorted(columns)


@needs_blender
def test_three_quarter_right_shows_the_face_and_more_of_the_left_arm(angles):
    quarter = angles["three_quarter_right"]
    assert quarter["yellow"] > SEEN and quarter["magenta"] <= UNSEEN
    assert quarter["red"] > 2 * quarter["blue"] > SEEN
    assert quarter.x["red"] > quarter.x["blue"]
    # Turned screen-left: the face plate sits left of the head's centre column.
    assert quarter.x["yellow"] < angles["front"].x["yellow"] - 5


@needs_blender
def test_low_angle_looks_up_into_the_sky(angles):
    low, front = angles["low"], angles["front"]
    assert low.fraction("sky") > 0.75 > front.fraction("sky") > 0.4
    assert low["yellow"] > SEEN


@needs_blender
def test_top_down_sees_no_sky_and_the_figure_from_above(angles):
    top = angles["top_down"]
    assert top["sky"] == 0
    assert top.x["red"] > W / 2 > top.x["blue"]          # left arm still screen-right
    assert top.y["yellow"] > top.y["magenta"]             # face towards the bottom of frame
    assert abs(top.x["yellow"] - W / 2) < 5               # straight down on the figure


@needs_blender
def test_a_take_has_the_frames_rate_and_size_it_was_asked_for(tmp_path):
    path = _render(tmp_path, "take", move="dolly_in", duration_s=1.0, azimuth_deg=0, elevation_deg=0)
    stream = json.loads(subprocess.run(
        ["ffprobe", "-v", "error", "-count_packets", "-select_streams", "v:0", "-show_entries",
         "stream=codec_name,width,height,r_frame_rate,nb_read_packets,pix_fmt", "-of", "json", str(path)],
        capture_output=True, text=True, check=True).stdout)["streams"][0]
    assert stream["codec_name"] == "h264" and stream["pix_fmt"] == "yuv420p"
    assert (stream["width"], stream["height"]) == (W, H)
    assert Fraction(stream["r_frame_rate"]) == 24
    assert int(stream["nb_read_packets"]) == 24
    frames = _decode(path)
    assert len(frames) == 24
    first, last = Markers(frames[0]), Markers(frames[-1])
    figure = ("red", "blue", "yellow")
    # 35% closer: the figure would grow by 1/0.65^2 = 2.4x in area, less what
    # the frame edge crops (about 2x is measured).
    assert sum(last[c] for c in figure) > 1.5 * sum(first[c] for c in figure)
    assert last["red"] > first["red"] and last["blue"] > first["blue"]


@needs_blender
def test_an_orbit_changes_which_markers_are_visible(tmp_path):
    # A fast orbit left from 150 degrees (behind the subject's left shoulder)
    # round to 102 (just past its left profile): the right arm, seen past the
    # back at the start, goes out of view and the back plate mostly with it,
    # while more of the face plate comes round.
    path = _render(tmp_path, "orbit", move="orbit_left", duration_s=1.0, speed=1.6,
                   azimuth_deg=150, elevation_deg=0)
    frames = _decode(path)
    first, last = Markers(frames[0]), Markers(frames[-1])
    assert first["blue"] > SEEN * 5 and last["blue"] <= UNSEEN
    assert last["magenta"] < first["magenta"] / 3
    assert last["yellow"] > 2 * first["yellow"]
    assert first["red"] > SEEN * 10 and last["red"] > SEEN * 10  # the left arm throughout


# ---- framing: where the portal's previz aims, by shot size --------------------


@pytest.fixture(scope="module")
def framings(tmp_path_factory):
    """The portal's own blocking for a front-on previz at three shot sizes."""
    import uuid

    from moviecrew.portal.previz import PrevizRequest, blocking_for

    tmp = tmp_path_factory.mktemp("framing")
    measured = {}
    for framing in ("medium", "wide", "close-up"):
        blocking = blocking_for(PrevizRequest(request_id=uuid.uuid4(), angle="front", framing=framing, duration_s=1))
        path = render_previz(blocking, tmp / f"{framing}.mp4", width=W, height=H, blender=BLENDER)
        measured[framing] = Markers(_decode(path)[0])
    return measured


@needs_blender
def test_medium_puts_the_face_in_the_upper_half_and_fills_the_frame(framings):
    medium = framings["medium"]
    assert 0.1 * H < medium.y["yellow"] < 0.4 * H     # upper half, not at the very top
    assert medium.top["yellow"] > 0.05 * H
    arms_bottom = max(medium.bottom["red"], medium.bottom["blue"])
    assert arms_bottom - medium.top["yellow"] > 0.55 * H  # face to hands: over half the frame


@needs_blender
def test_wide_holds_the_whole_figure_feet_included(framings):
    wide = framings["wide"]
    assert wide["green"] > 20 and wide.bottom["green"] < H - 5   # feet in frame, above its bottom edge
    assert wide.top["yellow"] > 0.1 * H                         # head well inside the top
    assert wide.bottom["green"] - wide.top["yellow"] > 0.25 * H  # and not a speck


@needs_blender
def test_close_up_fills_the_frame_with_the_head(framings):
    close = framings["close-up"]
    assert abs(close.y["yellow"] - H / 2) < 0.1 * H             # face near the vertical centre
    assert close.bottom["yellow"] - close.top["yellow"] > 0.18 * H
    assert close.fraction("yellow") > 0.04
    assert close["green"] == 0                                  # no feet in a close-up
