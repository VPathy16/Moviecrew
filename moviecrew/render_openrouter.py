"""RenderClient backed by OpenRouter's video API.

One key, many models — the same shape `llm.AnthropicLLMClient` has, and the
reason this backend is worth having: the model becomes configuration rather
than a code change.

HTTP goes through `urllib` from the standard library rather than `requests`.
That is deliberate: MovieCrew's core has no third-party imports, which is
what lets the whole package drop into Blender's bundled Python with nothing
to install. A new dependency here would cost that.

The key is read from $OPENROUTER_API_KEY server-side and never travels in a
response. `transport` is injectable, which is how the tests exercise every
path with no network and no key.

Endpoints (https://openrouter.ai/docs):
  POST /api/v1/videos          submit, returns an id
  GET  /api/v1/videos/{id}     poll
  GET  /api/v1/videos/models   models and what each supports
"""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from typing import Any, Callable, Optional

from .render import (
    CostModel,
    JobStatus,
    RenderCapabilities,
    RenderClient,
    RenderJob,
    ShotSpec,
)

API_ROOT = "https://openrouter.ai/api/v1"
DEFAULT_MODEL = "bytedance/seedance-2.5"
API_KEY_ENV = "OPENROUTER_API_KEY"

# `allowed_passthrough_parameters` containing "generate_audio" is the
# documented catalogue signal for audio support, but is not reliable in
# practice: a live-captured bytedance/seedance-2.5 catalogue entry omitted
# "generate_audio" from that list despite OpenRouter's own announcement
# that Seedance 2.5 supports it (and bills identically whether audio is on
# or off) — https://openrouter.ai/blog/insights/seedance-2-5-review/.
# Listed here as a hand-verified override, the same precedent as
# CHARACTER_VIDEO_MODELS in film_workflow.py: documented fact, not an
# inference from a catalogue field that has already been wrong once.
KNOWN_AUDIO_CAPABLE_MODELS = {"bytedance/seedance-2.5"}
# Models that always make sound and refuse generate_audio=false. OpenRouter's
# guide for meta/muse-video-2: "passing generate_audio: false is rejected."
ALWAYS_AUDIO_MODELS = {"meta/muse-video-2"}

# Keys inside a catalogue entry's `pricing_skus`. The second one is how a
# model declares it accepts a driving video: there is no separate flag, but a
# model that prices video input takes video input.
VIDEO_SKU = "video_tokens"
VIDEO_INPUT_SKU = "video_tokens_with_video_input"

COST_UNIT_VIDEO_TOKEN = "usd_per_video_token"
COST_UNIT_CLIP = "usd"

# OpenRouter reports many status spellings; anything unrecognised is treated
# as still running rather than as success, so a caller never downloads a
# half-finished render.
_STATUS_MAP: dict[str, JobStatus] = {
    "queued": JobStatus.PENDING,
    "pending": JobStatus.PENDING,
    "starting": JobStatus.PENDING,
    "in_progress": JobStatus.RUNNING,
    "processing": JobStatus.RUNNING,
    "running": JobStatus.RUNNING,
    "succeeded": JobStatus.SUCCEEDED,
    "success": JobStatus.SUCCEEDED,
    "completed": JobStatus.SUCCEEDED,
    "complete": JobStatus.SUCCEEDED,
    "failed": JobStatus.FAILED,
    "error": JobStatus.FAILED,
    "cancelled": JobStatus.CANCELLED,
    "canceled": JobStatus.CANCELLED,
}


class RenderError(RuntimeError):
    """A backend call that could not be completed."""

    def __init__(self, message: str, *, status_code: Optional[int] = None):
        super().__init__(message)
        self.status_code = status_code


def _urllib_transport(
    method: str, url: str, headers: dict[str, str], body: Optional[dict]
) -> dict[str, Any]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return json.loads(response.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", "replace")[:400]
        raise RenderError(f"{method} {url} failed ({exc.code}): {detail}", status_code=exc.code) from exc
    except urllib.error.URLError as exc:
        raise RenderError(f"{method} {url} unreachable: {exc.reason}") from exc


def _status_of(payload: dict[str, Any]) -> JobStatus:
    raw = str(payload.get("status", "")).lower()
    return _STATUS_MAP.get(raw, JobStatus.RUNNING)


def _video_url_of(payload: dict[str, Any]) -> Optional[str]:
    """Dig the output URL out of the shapes OpenRouter returns.

    A completed job returns its result under `unsigned_urls` — a list, and
    "unsigned" meaning the URL carries no credentials of its own, so fetching
    it needs the API key (see `fetch`). Confirmed against a live render;
    the other shapes are kept as fallbacks.
    """
    unsigned = payload.get("unsigned_urls")
    if isinstance(unsigned, list) and unsigned and isinstance(unsigned[0], str):
        return unsigned[0]

    for key in ("video_url", "url", "output_url"):
        if isinstance(payload.get(key), str):
            return payload[key]
    output = payload.get("output") or payload.get("video")
    if isinstance(output, str):
        return output
    if isinstance(output, dict):
        for key in ("url", "video_url"):
            if isinstance(output.get(key), str):
                return output[key]
    if isinstance(output, list) and output:
        first = output[0]
        if isinstance(first, str):
            return first
        if isinstance(first, dict):
            return first.get("url") or first.get("video_url")
    return None


def _cost_of(payload: dict[str, Any]) -> Optional[float]:
    usage = payload.get("usage")
    if isinstance(usage, dict):
        cost = usage.get("cost")
        if isinstance(cost, (int, float)):
            return float(cost)
    cost = payload.get("cost")
    return float(cost) if isinstance(cost, (int, float)) else None


# Words in a `pricing_skus` key that name an output resolution. A key without
# one is the model's default price.
_RESOLUTION_TOKENS = ("360p", "480p", "720p", "768p", "1080p", "2k", "4k")
# Per-image charges, added once for every picture the request carries.
_PER_IMAGE_SKUS = ("reference_images", "reference_input_images", "cents_per_image_input")
_MINIMUM_SKU = "minimum_cents_per_generation"


def _usd(key: str, value: Any) -> Optional[float]:
    try:
        price = float(value)
    except (TypeError, ValueError):
        return None
    if price < 0:
        return None
    return price / 100 if "cents" in key.lower().split("_") else price


def price_per_second(
    skus: dict[str, Any], *, resolution: str, audio: bool, references: bool
) -> Optional[float]:
    """The USD price of one second of output for this request, or None.

    OpenRouter names its per-second SKUs freely (`duration_seconds_720p`,
    `cents_per_second_output_high_1080p`, `video_output_seconds_720p`,
    `duration_seconds_with_audio`), so this reads the words in each key: a
    resolution word picks the row for that resolution (a key with none is
    the default), `with_audio` / `without_audio` pick by sound, and a
    `reference` row applies when the request carries reference images. Input
    and continuation rows bill for something other than generated output and
    are skipped. When two rows still fit (a low and a high quality tier),
    the dearer one is used, so the estimate errs high, never low. None means
    the model prices some other way (per video token, per megapixel) and the
    caller must show the cost as unknown.
    """
    rows = []
    for key, value in (skus or {}).items():
        k = key.lower()
        if "second" not in k or any(w in k for w in ("input", "continuation", "megapixel", "hdr")):
            continue
        if k.startswith("long_"):
            continue
        usd = _usd(k, value)
        if usd is None:
            continue
        words = k.split("_")
        res = next((t for t in _RESOLUTION_TOKENS if t in words), None)
        sound = True if "with_audio" in k else False if "without_audio" in k else None
        rows.append({"usd": usd, "res": res, "sound": sound, "ref": "reference" in k})
    if not rows:
        return None
    ref_rows = [r for r in rows if r["ref"]]
    rows = ref_rows if references and ref_rows else [r for r in rows if not r["ref"]] or rows
    if any(r["sound"] is not None for r in rows):
        rows = [r for r in rows if r["sound"] in (audio, None)] or rows
    wanted = (resolution or "").lower()
    picked = [r for r in rows if r["res"] == wanted] or [r for r in rows if r["res"] is None]
    if not picked:
        return None
    return max(r["usd"] for r in picked)


def _lists_video_input(modalities: Any) -> bool:
    """Whether a catalogue entry's `input_modalities` names video (as a string or a typed entry)."""
    if not isinstance(modalities, (list, tuple)):
        return False
    return any(item == "video" or (isinstance(item, dict) and item.get("type") == "video") for item in modalities)


class OpenRouterRenderClient(RenderClient):
    name = "openrouter"

    def __init__(
        self,
        *,
        api_key: Optional[str] = None,
        model: str = DEFAULT_MODEL,
        api_root: str = API_ROOT,
        transport: Optional[Callable[..., dict[str, Any]]] = None,
        referer: str = "https://github.com/VPathy16/Moviecrew",
        title: str = "MovieCrew",
    ) -> None:
        self.model = model
        self.api_root = api_root.rstrip("/")
        self._transport = transport or _urllib_transport
        self._referer = referer
        self._title = title
        self._models_cache: Optional[list[dict[str, Any]]] = None

        # An injected transport is the test seam, and needs no key.
        self._api_key = api_key or os.environ.get(API_KEY_ENV, "")
        if not self._api_key and transport is None:
            raise RenderError(
                f"OpenRouterRenderClient needs an API key: set {API_KEY_ENV} in the "
                "environment, or pass api_key=... explicitly."
            )

    # ------------------------------------------------------------------ #
    # HTTP                                                                #
    # ------------------------------------------------------------------ #

    def _headers(self) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self._api_key}",
            "Content-Type": "application/json",
            "HTTP-Referer": self._referer,
            "X-Title": self._title,
        }

    def _call(self, method: str, path: str, body: Optional[dict] = None) -> dict[str, Any]:
        return self._transport(method, f"{self.api_root}{path}", self._headers(), body)

    # ------------------------------------------------------------------ #
    # Models and capabilities                                             #
    # ------------------------------------------------------------------ #

    def models(self) -> list[dict[str, Any]]:
        if self._models_cache is None:
            payload = self._call("GET", "/videos/models")
            data = payload.get("data", payload.get("models", []))
            self._models_cache = data if isinstance(data, list) else []
        return self._models_cache

    def _model_entry(self, model: str) -> dict[str, Any]:
        for entry in self.models():
            if entry.get("id") == model:
                return entry
        return {}

    def capabilities(self, model: Optional[str] = None) -> RenderCapabilities:
        """Read a model's real limits from the catalogue.

        The field names here are the ones `/videos/models` actually returns —
        `supported_frame_images`, `pricing_skus` — not the plausible-looking
        names this once guessed at. Guessing was not a harmless slip: every
        lookup missed, so `supports_first_last_frame` was False for every
        model on the service, the cost model was always zero, and callers
        branching on capabilities could never reach the paths those models
        do support. The older names are still accepted so a differently
        shaped catalogue does not regress.

        Falls back to conservative values when the catalogue is unreachable
        or silent about a field — under-promising costs a shorter clip,
        over-promising costs a rejected request after the user has waited.
        """
        entry = self._model_entry(model or self.model)

        durations = entry.get("supported_durations") or entry.get("durations") or []
        numeric = [int(d) for d in durations if str(d).isdigit()]
        max_duration = max(numeric) if numeric else int(entry.get("max_duration_s") or 8)

        resolutions = tuple(
            str(r) for r in (entry.get("supported_resolutions") or entry.get("resolutions") or ())
        )
        ratios = tuple(
            str(r)
            for r in (entry.get("supported_aspect_ratios") or entry.get("aspect_ratios") or ())
        )

        skus = entry.get("pricing_skus") or {}

        # Nothing in the catalogue says "this model takes a video". The
        # billing SKUs do: a model priced for video input accepts video
        # input, and one that never bills for it does not.
        max_videos = int(entry.get("max_video_references") or 0)
        if not max_videos and (
            VIDEO_INPUT_SKU in skus or entry.get("supports_video_reference")
            or _lists_video_input(entry.get("input_modalities"))
        ):
            max_videos = 1

        # `supported_frame_images` is a list of the positions a model accepts
        # (["first_frame", "last_frame"]), so its emptiness is the flag.
        frame_images = entry.get("supported_frame_images")
        if frame_images is None:
            frame_images = entry.get("supports_frame_images", entry.get("frame_images"))

        # The unit follows the source, because these are not the same thing:
        # a pricing SKU is per video token, the legacy field was per clip or
        # per second. Reporting one as the other would make an estimate wrong
        # by four orders of magnitude.
        pricing = entry.get("pricing") or {}
        legacy = pricing.get("video") or pricing.get("per_second")
        if skus.get(VIDEO_SKU):
            amount, unit = float(skus[VIDEO_SKU]), COST_UNIT_VIDEO_TOKEN
        elif legacy:
            amount, unit = float(legacy), COST_UNIT_CLIP
        else:
            amount, unit = 0.0, COST_UNIT_CLIP

        return RenderCapabilities(
            max_duration_s=max_duration,
            supported_durations=tuple(numeric),
            supported_resolutions=resolutions,
            supported_aspect_ratios=ratios,
            supports_first_last_frame=bool(frame_images),
            supports_video_reference=max_videos > 0,
            # A result here is not a reusable input. `fetch` attaches a Bearer
            # token to download it for exactly that reason, and a URL handed
            # onward as someone else's `video_urls` entry carries no such
            # header. Accepting a video reference says nothing about whether
            # this provider's own output can be one, so it is answered
            # separately rather than inferred from the line above.
            produces_reusable_video_reference=False,
            max_video_references=max_videos,
            max_image_references=(
                int(entry["max_image_references"])
                if entry.get("max_image_references") is not None
                else None
            ),
            # OpenRouter's real /videos/models schema has no dedicated audio
            # capability field at all — "supports_audio" was a plausible-
            # looking guess that never matched anything, so this silently
            # read False for every model, on every request, same failure
            # shape as the frame_images guess above. The documented signal
            # is whether "generate_audio" (the actual request parameter) is
            # in the model's own allowed_passthrough_parameters list. The
            # legacy key is still checked first so a differently shaped
            # catalogue does not regress, exactly as above.
            # The live catalogue (read 2026-12) states it outright in a
            # top-level boolean, "generate_audio", on every model; the
            # passthrough list no longer mentions it for any of them, which
            # left sound switched off for all models but the override below.
            supports_audio=bool(
                entry.get("generate_audio") is True
                or entry.get("supports_audio")
                or "generate_audio" in (entry.get("allowed_passthrough_parameters") or ())
                or (model or self.model) in KNOWN_AUDIO_CAPABLE_MODELS
            ),
            cost_model=CostModel(unit=unit, amount=amount),
        )

    def estimate_cost(self, spec: ShotSpec, *, model: str) -> Optional[float]:
        """What `spec` should cost on `model`, from the catalogue's own prices.

        Per-second models are priced as seconds x the matching SKU, plus any
        per-image charge, raised to the model's minimum. Models billed per
        video token or per megapixel return None (unknown), never a guess:
        these renders bill real money.
        """
        skus = self._model_entry(model).get("pricing_skus") or {}
        images = len(spec.reference_images) + bool(spec.first_frame) + bool(spec.last_frame)
        per_second = price_per_second(
            skus,
            resolution=spec.resolution,
            audio=bool(spec.generate_audio or model in ALWAYS_AUDIO_MODELS),
            references=bool(spec.reference_images),
        )
        if per_second is None:
            return None
        total = per_second * spec.duration_s
        for key in _PER_IMAGE_SKUS:
            if key in skus and images:
                total += (_usd(key, skus[key]) or 0.0) * images
        if _MINIMUM_SKU in skus:
            total = max(total, _usd(_MINIMUM_SKU, skus[_MINIMUM_SKU]) or 0.0)
        return round(total, 4)

    # ------------------------------------------------------------------ #
    # Submit / poll / fetch                                               #
    # ------------------------------------------------------------------ #

    def build_request(self, spec: ShotSpec, *, model: str) -> dict[str, Any]:
        """The request body for `spec`. Pure, so tests can assert on it.

        Image anchors use the documented top-level frame_images contract;
        identity/style references use input_references. Reference video retains
        the legacy provider-specific path.
        """
        capabilities = self.capabilities(model)
        body: dict[str, Any] = {
            "model": model,
            "prompt": spec.prompt,
            "duration": capabilities.clamp_duration(spec.duration_s),
        }
        if spec.aspect_ratio:
            body["aspect_ratio"] = spec.aspect_ratio
        if spec.resolution:
            body["resolution"] = spec.resolution
        if spec.seed is not None:
            body["seed"] = spec.seed
        body["generate_audio"] = bool(spec.generate_audio) or model in ALWAYS_AUDIO_MODELS

        options: dict[str, Any] = {}
        frames = []
        for frame_type, url in (("first_frame", spec.first_frame), ("last_frame", spec.last_frame)):
            if url:
                supported = self._model_entry(model).get("supported_frame_images", [])
                if frame_type not in supported:
                    raise ValueError(f"This model does not support {frame_type}")
                frames.append({"type":"image_url", "image_url":{"url":url}, "frame_type":frame_type})
        # A reference video travels in `input_references` as a `video_url`
        # entry, next to any reference images. The API treats a request with
        # `frame_images` as image-to-video and lets the frames win, so a video
        # reference only has effect when no frame is pinned; it is still sent,
        # so what was asked for is what the provider receives.
        references = []
        if frames:
            body["frame_images"] = frames
        elif spec.reference_images:
            references = [{"type":"image_url", "image_url":{"url":url}} for url in capabilities.cap_image_references(spec.reference_images)]
        if spec.reference_video and capabilities.supports_video_reference:
            references.append({"type":"video_url", "video_url":{"url":spec.reference_video}})
        if references:
            body["input_references"] = references
        if spec.negative_prompt:
            options["negative_prompt"] = spec.negative_prompt
        if options:
            body["provider"] = {"options": options}

        return body

    def _job_from(self, payload: dict[str, Any], spec_shot_id: str, model: str) -> RenderJob:
        return RenderJob(
            job_id=str(payload.get("id") or payload.get("request_id") or ""),
            shot_id=spec_shot_id,
            status=_status_of(payload),
            backend=self.name,
            model=model,
            video_url=_video_url_of(payload),
            cost=_cost_of(payload),
            error=payload.get("error") if isinstance(payload.get("error"), str) else None,
            raw=payload,
        )

    def submit(self, spec: ShotSpec, *, model: str) -> RenderJob:
        body = self.build_request(spec, model=model)
        try:
            payload = self._call("POST", "/videos", body)
        except RenderError as exc:
            return RenderJob(
                job_id="",
                shot_id=spec.shot_id,
                status=JobStatus.FAILED,
                backend=self.name,
                model=model,
                error=str(exc),
                raw={"http_status": exc.status_code},
            )
        return self._job_from(payload, spec.shot_id, model)

    def poll(self, job_id: str) -> RenderJob:
        try:
            payload = self._call("GET", f"/videos/{job_id}")
        except RenderError as exc:
            return RenderJob(
                job_id=job_id,
                shot_id="",
                status=JobStatus.FAILED,
                backend=self.name,
                error=str(exc),
            )
        job = self._job_from(payload, str(payload.get("shot_id") or ""), self.model)
        job.job_id = job.job_id or job_id
        return job

    def fetch(self, job: RenderJob, out_path: str) -> Optional[str]:
        if job.status is not JobStatus.SUCCEEDED or not job.video_url:
            return None
        os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)

        # An OpenRouter result URL is unsigned: it sits behind the same API
        # auth as everything else, so a bare GET gets a 401. Sending the key
        # is harmless for a URL that does not need it.
        request = urllib.request.Request(job.video_url)
        if job.video_url.startswith(self.api_root) or "openrouter.ai" in job.video_url:
            request.add_header("Authorization", f"Bearer {self._api_key}")
        try:
            with urllib.request.urlopen(request, timeout=300) as response:
                data = response.read()
        except (urllib.error.URLError, OSError):
            return None
        with open(out_path, "wb") as handle:
            handle.write(data)
        return out_path
