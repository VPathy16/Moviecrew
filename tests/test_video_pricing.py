"""Video cost estimates read from OpenRouter's `pricing_skus`.

Offline: the catalogue rows are copied from the live /videos/models
response (2026-12-20), so the shapes are real ones.
"""
from __future__ import annotations

import pytest

from moviecrew.render import ShotSpec
from moviecrew.render_openrouter import OpenRouterRenderClient, price_per_second

CATALOGUE = [
    {"id": "alibaba/happywan", "pricing_skus": {
        "duration_seconds_480p": "0.05", "duration_seconds_720p": "0.1", "duration_seconds_1080p": "0.2",
        "input_video_seconds_720p": "0.1"}},
    {"id": "meta/muse-video-2", "pricing_skus": {
        "video_input_seconds": "0.08", "video_output_seconds_720p": "0.08"}},
    {"id": "google/veo-3.1", "pricing_skus": {
        "duration_seconds_with_audio": "0.40", "duration_seconds_with_audio_4k": "0.60",
        "duration_seconds_without_audio": "0.20", "duration_seconds_without_audio_4k": "0.40"}},
    {"id": "black-forest-labs/flux-3-1-video", "pricing_skus": {
        "cents_per_second_output_low_720p": "10", "cents_per_second_output_high_720p": "12",
        "cents_per_second_reference_low_720p": "11", "cents_per_second_reference_high_720p": "13"}},
    {"id": "minimax/hailuo-3", "pricing_skus": {"duration_seconds": "0.13", "reference_images": "0.04"}},
    {"id": "runway/aleph-2", "pricing_skus": {
        "cents_per_second_output": "28", "minimum_cents_per_generation": "56"}},
    {"id": "bytedance/seedance-2.0", "pricing_skus": {"video_tokens": "0.000007"}},
    {"id": "heygen/avatar-6", "pricing_skus": {"duration_seconds_1080p": "0.1"}},
]


@pytest.fixture
def client():
    return OpenRouterRenderClient(transport=lambda *a, **k: {"data": CATALOGUE})


def spec(**kw):
    base = dict(shot_id="s1", prompt="p", duration_s=5, resolution="720p")
    base.update(kw)
    return ShotSpec(**base)


def test_per_second_model_at_the_requested_resolution(client):
    assert client.estimate_cost(spec(), model="alibaba/happywan") == pytest.approx(0.50)
    assert client.estimate_cost(spec(resolution="1080p"), model="alibaba/happywan") == pytest.approx(1.00)


def test_matches_the_real_muse_charge(client):
    # A 4 s Muse Video 2 clip was billed $0.32 on 2026-12-20.
    assert client.estimate_cost(spec(duration_s=4), model="meta/muse-video-2") == pytest.approx(0.32)


def test_audio_picks_the_with_audio_row(client):
    assert client.estimate_cost(spec(generate_audio=True), model="google/veo-3.1") == pytest.approx(2.00)
    assert client.estimate_cost(spec(generate_audio=False), model="google/veo-3.1") == pytest.approx(1.00)


def test_cents_rows_reference_rows_and_the_dearer_tier(client):
    assert client.estimate_cost(spec(), model="black-forest-labs/flux-3-1-video") == pytest.approx(0.60)
    with_refs = spec(reference_images=["a.png"])
    assert client.estimate_cost(with_refs, model="black-forest-labs/flux-3-1-video") == pytest.approx(0.65)


def test_per_image_charge_is_added(client):
    refs = spec(reference_images=["a.png", "b.png"])
    assert client.estimate_cost(refs, model="minimax/hailuo-3") == pytest.approx(0.65 + 0.08)


def test_minimum_charge_applies(client):
    assert client.estimate_cost(spec(duration_s=1), model="runway/aleph-2") == pytest.approx(0.56)
    assert client.estimate_cost(spec(duration_s=5), model="runway/aleph-2") == pytest.approx(1.40)


def test_unknown_pricing_stays_unknown(client):
    assert client.estimate_cost(spec(), model="bytedance/seedance-2.0") is None
    # No 720p row and no default row: no guess from another resolution.
    assert client.estimate_cost(spec(), model="heygen/avatar-6") is None
    assert client.estimate_cost(spec(), model="not/in-catalogue") is None


def test_price_per_second_skips_input_rows():
    assert price_per_second({"input_video_seconds_720p": "0.1"}, resolution="720p",
                            audio=False, references=False) is None
