"""What a new film is made of in the phone app: a genre, a format and a director style.

The three are independent picks. A genre says what the story is (comedy,
thriller); a format says what shape it is delivered in (feature, series
episode, vertical microdrama); a director style says how it looks and moves,
and which video model tier renders it, which is what sets the price.

Director styles are named for the way they shoot, never after a real person:
a paid product that sells "a James Cameron film" trades on a name it has no
right to, and app review treats it as impersonation. Each style's
description says what it does on screen instead.

The app reads all of this from `GET /api/catalogue`, so a new genre or style
is a change here and nowhere else. Prices are resolved from the live
OpenRouter video catalogue when it can be reached and fall back to the
figures below (checked 2026-12-23) when it cannot.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any, Iterable, Mapping, Optional


@dataclass(frozen=True)
class Genre:
    id: str
    label: str
    tagline: str
    writer: str          # what the writer is told about this genre
    palette: tuple[str, str]  # two hex colours the app uses for the card


@dataclass(frozen=True)
class Format:
    id: str
    label: str
    tagline: str
    aspect_ratio: str
    target_minutes: tuple[float, float]
    flow: str            # the formats.py flow this maps onto
    icon: str


@dataclass(frozen=True)
class Tier:
    id: str
    label: str
    model: str
    resolution: str
    audio: bool
    fallback_usd_per_second: float


@dataclass(frozen=True)
class DirectorStyle:
    id: str
    label: str
    tagline: str
    look: str            # what the cinematographer and prompt artist are told
    pacing: str          # what the editor is told
    tier: str
    suits: tuple[str, ...]  # genre ids this style is strongest at
    palette: tuple[str, str]


GENRES: tuple[Genre, ...] = (
    Genre('action', 'Action', 'Chases, fights and a ticking clock',
          'Escalating set pieces, a clear physical goal and a deadline. Every scene raises the stakes; dialogue is short and functional.',
          ('#FF5A36', '#3B0D05')),
    Genre('comedy', 'Comedy', 'Set-ups, reversals and timing',
          'Characters want something badly and go about it the wrong way. Plant set-ups early and pay them off; end scenes on a laugh or a reversal.',
          ('#FFC53D', '#3D2A00')),
    Genre('drama', 'Drama', 'People under pressure',
          'Grounded characters facing a hard choice. Conflict comes from what people want from each other; subtext over speeches.',
          ('#8EA4C8', '#141B29')),
    Genre('romance', 'Romance', 'Two people, one obstacle',
          'Two leads whose chemistry shows in small gestures. A real obstacle keeps them apart; the turning points are emotional, not plot twists.',
          ('#FF7AA2', '#3A0F1E')),
    Genre('thriller', 'Thriller', 'Suspense that never lets go',
          'The audience knows a danger the hero does not. Withhold information, tighten the walls, and turn the screw every scene.',
          ('#5AD1C9', '#06211F')),
    Genre('horror', 'Horror', 'Dread, then the scare',
          'Build dread with what is unseen. A rule the monster follows, a place the characters cannot leave, and quiet before every scare.',
          ('#C23B3B', '#1A0606')),
    Genre('scifi', 'Sci-fi', 'One big idea, followed through',
          'One speculative idea and its human cost. Show the world through behaviour and objects, not exposition.',
          ('#6C8CFF', '#0B1440')),
    Genre('fantasy', 'Fantasy', 'Worlds with their own rules',
          'A world with clear rules of magic or myth. A quest with a cost; wonder grounded in a personal stake.',
          ('#B48CFF', '#1E0F3D')),
    Genre('crime', 'Crime', 'Heists, cops and consequences',
          'A plan, the people who carry it out and what goes wrong. Moral lines blur; every character has a code.',
          ('#D6A35C', '#2A1A06')),
    Genre('family', 'Family', 'Warm, funny, for every age',
          'A warm adventure with a lesson that is earned, not told. Clear stakes, gentle humour and nothing too frightening.',
          ('#5CCB7A', '#0A2A13')),
)

FORMATS: tuple[Format, ...] = (
    Format('feature', 'Feature film', 'Scene by scene, for the big screen', '16:9', (10, 120), 'film', 'clapperboard'),
    Format('short', 'Short film', 'A complete story in minutes', '16:9', (1, 10), 'short_film', 'film'),
    Format('series', 'Series episode', 'Episodes with a cliffhanger', '16:9', (5, 30), 'film', 'tv'),
    Format('microdrama', 'Microdrama', 'Vertical episodes for phones', '9:16', (1, 3), 'micro_drama', 'smartphone'),
)

# What each tier renders with. The model id is the OpenRouter video model.
TIERS: tuple[Tier, ...] = (
    Tier('indie', 'Indie', 'alibaba/wan-3.0', '720p', False, 0.10),
    Tier('studio', 'Studio', 'alibaba/happywan-prime', '1080p', False, 0.28),
    Tier('blockbuster', 'Blockbuster', 'google/veo-3.1', '1080p', True, 0.40),
)

DIRECTOR_STYLES: tuple[DirectorStyle, ...] = (
    DirectorStyle('epic-spectacle', 'Epic Spectacle', 'Vast worlds, sweeping cameras',
                  'Huge scale and fully realised worlds. Wide establishing shots, crane and drone moves, deep focus, rich effects work, saturated blues and golds.',
                  'Patient build-ups that pay off in long set pieces.', 'blockbuster',
                  ('scifi', 'action', 'fantasy'), ('#2F7BFF', '#071833')),
    DirectorStyle('mind-bender', 'Mind Bender', 'Big ideas, practical realism',
                  'Large-format realism, practical-looking effects, cool desaturated palette, symmetrical wides intercut with tight faces.',
                  'Cross-cutting timelines that converge; rising music under the final act.', 'blockbuster',
                  ('scifi', 'thriller', 'drama'), ('#7A8CA3', '#10161F')),
    DirectorStyle('masala-mass', 'Masala Mass', 'Hero entries, songs, punch lines',
                  'Larger-than-life hero framing from low angles, slow-motion entries, dust and sparks, bold colour, crowd reactions.',
                  'Whistle moments every few minutes; a song break; an interval twist.', 'studio',
                  ('action', 'drama', 'comedy', 'romance'), ('#FF8A00', '#331A00')),
    DirectorStyle('kinetic-action', 'Kinetic Action', 'Handheld, fast, physical',
                  'Handheld and tracking shots close to the action, practical stunts, orange and teal contrast, long unbroken fight takes.',
                  'Short scenes, hard cuts, no breathing room until the finale.', 'studio',
                  ('action', 'crime', 'thriller'), ('#FF4D2E', '#2A0A04')),
    DirectorStyle('storybook-symmetry', 'Storybook Symmetry', 'Centred frames, pastel worlds',
                  'Perfectly centred symmetrical compositions, flat frontal staging, pastel palettes, whip pans and overhead inserts.',
                  'Brisk, chaptered, deadpan; cuts on the beat of the joke.', 'studio',
                  ('comedy', 'family', 'drama'), ('#F2A7B8', '#3A1F27')),
    DirectorStyle('pulp-dialogue', 'Pulp Dialogue', 'Talky scenes, sudden violence',
                  'Long two-shots for dialogue, low trunk and floor angles, bold needle-drop colour, close-ups on objects.',
                  'Scenes that run long on talk and end abruptly; chapters out of order.', 'studio',
                  ('crime', 'thriller', 'comedy'), ('#E8C547', '#2B2405')),
    DirectorStyle('suspense-master', 'Suspense Master', 'The camera knows too much',
                  'Voyeuristic point-of-view shots, slow push-ins, dolly zooms, staircases and windows, high-contrast shadows.',
                  'Hold the shot longer than is comfortable; release with a hard cut.', 'studio',
                  ('thriller', 'horror', 'crime'), ('#9AA6B2', '#0E1216')),
    DirectorStyle('neon-noir', 'Neon Noir', 'Rain, neon and shadows',
                  'Night exteriors, wet streets reflecting neon magenta and cyan, low-key lighting, silhouettes and smoke.',
                  'Slow and moody, synth score, sudden bursts of violence.', 'studio',
                  ('crime', 'thriller', 'scifi'), ('#FF2E88', '#1A0024')),
    DirectorStyle('gothic-fantasy', 'Gothic Fantasy', 'Creatures, candlelight, wonder',
                  'Ornate production design, practical-looking creatures, candlelit amber against deep teal, fairy-tale framing.',
                  'Lyrical and unhurried; wonder before horror.', 'blockbuster',
                  ('fantasy', 'horror', 'drama'), ('#3FB8A9', '#071F1C')),
    DirectorStyle('quiet-realism', 'Quiet Realism', 'Natural light, honest moments',
                  'Natural and window light, long observational takes, handheld at eye level, muted real-world colour.',
                  'Let scenes breathe; silence over score.', 'indie',
                  ('drama', 'romance', 'family'), ('#B5A58A', '#221D14')),
    DirectorStyle('golden-romance', 'Golden Romance', 'Golden hour, soft focus',
                  'Golden-hour backlight, shallow focus, lens flares, warm skin tones, slow dolly moves around the couple.',
                  'Lingering looks, montage over music, a big final gesture.', 'indie',
                  ('romance', 'drama', 'comedy'), ('#FFB15C', '#3A2008')),
    DirectorStyle('bright-comedy', 'Bright Comedy', 'Clean frames, sharp timing',
                  'Bright even lighting, wide frames that show the whole gag, quick reaction close-ups, cheerful colour.',
                  'Fast rhythm; cut on the punchline; tag every scene.', 'indie',
                  ('comedy', 'family', 'romance'), ('#4CC9F0', '#062430')),
)

_BY_TIER = {t.id: t for t in TIERS}
_BY_STYLE = {d.id: d for d in DIRECTOR_STYLES}
_BY_GENRE = {g.id: g for g in GENRES}
_BY_FORMAT = {f.id: f for f in FORMATS}


def usd_per_second(tier: Tier, entry: Optional[Mapping[str, Any]] = None) -> tuple[float, bool]:
    """The tier's price per second of output, and whether it came from the live catalogue.

    OpenRouter names its per-second SKUs several ways; the ones read here
    are the shapes its catalogue uses today. Prices billed per video token
    are not converted (that needs the frame size and frame rate), so a tier
    on such a model keeps its fallback figure.
    """
    skus = (entry or {}).get('pricing_skus') or {}
    res = tier.resolution
    usd_keys = (
        [f'duration_seconds_with_audio_{res}', 'duration_seconds_with_audio'] if tier.audio else []
    ) + [f'duration_seconds_without_audio_{res}', f'duration_seconds_{res}', f'video_output_seconds_{res}',
         'duration_seconds_without_audio', 'duration_seconds']
    for key in usd_keys:
        if key in skus:
            return round(float(skus[key]), 4), True
    for key in (f'cents_per_second_output_{res}', f'cents_per_video_output_second_{res}', 'cents_per_second_output'):
        if key in skus:
            return round(float(skus[key]) / 100, 4), True
    return tier.fallback_usd_per_second, False


def catalogue(models: Iterable[Mapping[str, Any]] = ()) -> dict[str, Any]:
    """Everything the app needs to build the new-film flow, as plain JSON."""
    entries = {m.get('id'): m for m in models}
    tiers = []
    for t in TIERS:
        price, live = usd_per_second(t, entries.get(t.model))
        tiers.append({**asdict(t), 'usd_per_second': price, 'price_is_live': live})
    return {
        'genres': [asdict(g) for g in GENRES],
        'formats': [asdict(f) for f in FORMATS],
        'tiers': tiers,
        'director_styles': [asdict(d) for d in DIRECTOR_STYLES],
    }


def brief_for(genre: str, format: str, director: str) -> dict[str, Any]:
    """The creative-brief fields a new film starts with, for the crew pipeline.

    Raises KeyError naming the unknown id, so the API can answer 422 with it.
    """
    g, f, d = _BY_GENRE[genre], _BY_FORMAT[format], _BY_STYLE[director]
    tier = _BY_TIER[d.tier]
    return {
        'flow': f.flow,
        'film_type': f.label,
        'genre': g.label,
        'aspect_ratio': f.aspect_ratio,
        'video_model': tier.model,
        'resolution': tier.resolution,
        'direction': f'{d.label}: {d.look} Pacing: {d.pacing}',
        'writer_notes': g.writer,
    }


if __name__ == '__main__':
    # `npm run snapshot` in mobile/: the catalogue the app ships with.
    import json
    print(json.dumps(catalogue(), indent=2))
