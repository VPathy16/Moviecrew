"""Project pipelines: Marketing (UGC, creator, ad), Short stories (micro drama,
short film) and Movies (the full film pipeline).

A flow is a preset over the one pipeline every project already runs. It does
not add agents or stages. It sets what the crew is told (a beat template, a
duration budget, vertical framing), the shape of the picture (aspect ratio),
how long shots may run, and which extra brief fields the person fills in.
Everything downstream (storyboard, video per shot, final cut, export) is the
same code for every flow.

`film` is the default and changes nothing: a project without a flow in its
brief behaves exactly as it did before flows existed.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Optional

FILM = 'film'

# The three pipelines a person picks from, in the order the picker shows them.
FAMILIES = (
    ('marketing', 'Marketing', 'UGC ads, creator posts and ads'),
    ('stories', 'Short stories', 'Micro dramas and short films'),
    ('movies', 'Movies', 'Full films, scene by scene'),
)


@dataclass(frozen=True)
class Flow:
    id: str
    label: str
    family: str
    film_type: str
    aspect_ratio: str
    default_duration_s: Optional[float]
    min_shot_s: float
    max_shot_s: float
    beats: tuple[str, ...] = ()
    brief_fields: tuple[str, ...] = ()
    guidance: dict[str, str] = field(default_factory=dict)

    description: str = ''

    @property
    def short_form(self) -> bool:
        """Whether shots carry beat_role, spoken_line and on_screen_text."""
        return bool(self.beats)


# Brief fields a short-form flow may carry, with the label the crew sees.
BRIEF_FIELDS = {
    'product': 'Product',
    'benefit': 'Main benefit to sell',
    'brand': 'Brand',
    'offer': 'Offer',
    'audience': 'Audience',
    'platform': 'Platform',
    'presenter': 'Presenter',
    'style': 'Video style',
    'cta': 'Call to action',
}

_SHORT_FORM_SHOTS = (
    'Every shot must also carry beat_role (one of the flow beats, lower case), '
    'spoken_line (the exact words said aloud in this shot, or "" if none) and '
    'on_screen_text (at most 7 words shown as a caption over this shot, or "" if none). '
    'The first shot is the hook and must grab attention inside its first 2 seconds. '
    'The last shot carries the call to action. Frame everything for a vertical phone '
    'screen: subjects centred, faces and products large in frame, nothing important at '
    'the far left or right edge.'
)

_SHORT_FORM_PROMPTER = (
    'This is short-form vertical video. If the shot has a spoken_line, the speaker says '
    'exactly those words on camera, lips moving in sync, and name it as native audio. '
    'Do not render on_screen_text inside the picture: it is added as a caption after '
    'generation, so keep the frame free of lettering. Product shots keep the product\'s '
    'real shape, colours and label exactly as its reference shows.'
)

_STORY_SHOTS = (
    'Every shot must also carry beat_role (one of the flow beats, lower case), '
    'spoken_line (the exact dialogue said aloud in this shot, or "" if none) and '
    'on_screen_text ("" unless a caption is essential). The first shot is the hook. '
    'Frame for a vertical phone screen: faces centred and large in frame.'
)

_STORY_PROMPTER = (
    'This is vertical short-form drama. If the shot has a spoken_line, the speaker says '
    'exactly those words on camera, lips moving in sync, and name it as native audio. '
    'Do not render on_screen_text inside the picture; keep the frame free of lettering.'
)

FLOWS: dict[str, Flow] = {
    FILM: Flow(
        id=FILM, label='Movie', family='movies', film_type='Feature film concept', aspect_ratio='16:9',
        default_duration_s=None, min_shot_s=5.0, max_shot_s=15.0,
        description='The full film pipeline: director, writer, cast and world, scene by scene.',
    ),
    'short_film': Flow(
        id='short_film', label='Short film', family='stories', film_type='Short film', aspect_ratio='16:9',
        default_duration_s=180.0, min_shot_s=4.0, max_shot_s=12.0,
        description='A complete story in a few minutes, landscape.',
        guidance={
            'director': (
                'This is a short film of a few minutes: one clear protagonist, one want, one '
                'turn and a resolved ending. Keep the cast to three people or fewer.'
            ),
            'writer': 'Write at most four scenes, each moving the single story forward.',
        },
    ),
    'micro_drama': Flow(
        id='micro_drama', label='Micro drama', family='stories', film_type='Micro drama episode',
        aspect_ratio='9:16', default_duration_s=90.0, min_shot_s=3.0, max_shot_s=8.0,
        beats=('hook', 'conflict', 'twist', 'cliffhanger'),
        brief_fields=('audience', 'platform', 'style'),
        description='Vertical episodes of about 90 seconds that end on a cliffhanger.',
        guidance={
            'director': (
                'This is one episode of a vertical micro drama for phone viewers. Beats in '
                'order: hook (a shocking moment in the first 3 seconds), conflict, twist, '
                'cliffhanger (end unresolved so viewers want the next episode). The outline '
                'has one line per beat. Emotions are big and clear; keep the cast to four or fewer.'
            ),
            'writer': (
                'Write two or three short scenes. Drive each with confrontation and dialogue; '
                'every scene ends on a reveal.'
            ),
            'designer': 'The look is glossy vertical drama: high contrast, rich colour, faces lit clearly.',
            'cinematographer': (
                'Favour close-ups and medium close-ups of faces, reaction shots and fast cuts. '
                + _STORY_SHOTS
            ),
            'prompter': _STORY_PROMPTER,
        },
    ),
    'ugc': Flow(
        id='ugc', label='UGC ad', family='marketing', film_type='UGC ad',
        description='A creator talks to camera about your product.', aspect_ratio='9:16',
        default_duration_s=30.0, min_shot_s=3.0, max_shot_s=8.0,
        beats=('hook', 'problem', 'demo', 'proof', 'cta'),
        brief_fields=('product', 'benefit', 'audience', 'platform', 'presenter', 'cta'),
        guidance={
            'director': (
                'This is a UGC (user-generated content) style ad: one everyday creator talking '
                'straight to a phone camera about a product they actually use. Plan exactly '
                'these beats in order: hook, problem, demo, proof, cta. The outline has one '
                'line per beat. Cast exactly one presenter character (the creator) matching '
                'the Presenter brief, plus nobody else unless the brief asks.'
            ),
            'writer': (
                'Write ONE scene in one ordinary real-life location (bedroom, kitchen, car, '
                'bathroom) that fits the product. Its acting_tasks give the presenter a '
                'casual, honest, slightly unpolished delivery to camera.'
            ),
            'designer': (
                'The look is phone-shot UGC: natural window light, handheld, unretouched, real '
                'home. The product is a prop with the id "product"; describe it exactly as '
                'the brief does and never redesign its packaging.'
            ),
            'cinematographer': (
                'Shots are handheld selfie or propped-phone framing at eye level. Use '
                'close-ups of the presenter for hook, problem and proof, and in-hand or '
                'in-use close-ups of the product for demo. ' + _SHORT_FORM_SHOTS
            ),
            'prompter': _SHORT_FORM_PROMPTER,
        },
    ),
    'creator': Flow(
        id='creator', label='Content creator', family='marketing', film_type='Creator video',
        description='Organic posts for your channel, on camera or faceless.', aspect_ratio='9:16',
        default_duration_s=45.0, min_shot_s=3.0, max_shot_s=8.0,
        beats=('hook', 'value', 'payoff', 'cta'),
        brief_fields=('audience', 'platform', 'presenter', 'style', 'cta'),
        guidance={
            'director': (
                'This is an organic short-form post for a content creator\'s own channel, '
                'not an ad. Beats in order: hook, three value points (each a "value" beat), '
                'payoff, cta (follow, comment or save). The outline has one line per beat. '
                'If the Video style is faceless, cast no on-camera presenter and carry the '
                'video with voiceover lines over b-roll; otherwise cast exactly one presenter '
                'matching the Presenter brief.'
            ),
            'writer': (
                'Write ONE scene unless the topic needs a second location. Keep every beat '
                'concrete and useful: a specific tip, number or example, not a generality.'
            ),
            'designer': (
                'The look is a polished creator channel: clean background, soft key light, '
                'consistent colour. Keep the presenter\'s look fixed across shots.'
            ),
            'cinematographer': (
                'Mix talking-head close-ups with quick b-roll inserts that show each value '
                'point. ' + _SHORT_FORM_SHOTS
            ),
            'prompter': _SHORT_FORM_PROMPTER,
        },
    ),
    'ad': Flow(
        id='ad', label='Ad', family='marketing', film_type='Advertisement',
        description='A polished brand ad with product shots, offer and end card.', aspect_ratio='9:16',
        default_duration_s=15.0, min_shot_s=2.0, max_shot_s=6.0,
        beats=('hook', 'hero', 'benefit', 'offer', 'cta'),
        brief_fields=('brand', 'product', 'benefit', 'offer', 'audience', 'platform', 'cta'),
        guidance={
            'director': (
                'This is a polished brand or performance ad. Beats in order: hook, hero '
                '(the product revealed), benefit (lifestyle or result), offer, cta. The '
                'outline has one line per beat. Cast people only if the brief needs them.'
            ),
            'writer': (
                'Write one or two scenes: a product stage for hero shots and, if useful, one '
                'lifestyle location. Never contradict the brief\'s offer or claims; invent no '
                'prices, discounts or claims the brief does not give.'
            ),
            'designer': (
                'The look is a premium commercial: controlled studio light, clean surfaces, '
                'brand-consistent palette. The product is a prop with the id "product"; '
                'describe it exactly as the brief does and never redesign its packaging.'
            ),
            'cinematographer': (
                'Use product shot types: packshot (product alone, centred, clean background), '
                'macro detail, in-hand, and lifestyle in use. The hero beat is a packshot. '
                + _SHORT_FORM_SHOTS
            ),
            'prompter': _SHORT_FORM_PROMPTER,
        },
    ),
}


def get(flow_id: Optional[str]) -> Flow:
    """The flow with this id; the film flow for None, '' or an unknown id."""
    return FLOWS.get(flow_id or FILM, FLOWS[FILM])


def of_brief(brief: Optional[dict]) -> Flow:
    return get((brief or {}).get('flow'))


def clean_details(flow: Flow, details: Optional[dict]) -> dict[str, str]:
    """Keep only this flow's brief fields, as trimmed, bounded strings."""
    details = details or {}
    clean = {}
    for key in flow.brief_fields:
        value = details.get(key)
        if isinstance(value, str) and value.strip():
            clean[key] = value.strip()[:1000]
    return clean


def guidance(brief: Optional[dict], role: str) -> str:
    """Extra instructions for one crew role, or '' for the film flow."""
    flow = of_brief(brief)
    if not flow.guidance:
        return ''
    parts = [f'\nProject flow: {flow.label}. ' + flow.guidance.get(role, '')]
    details = (brief or {}).get('flow_details') or {}
    if details:
        lines = '; '.join(f'{BRIEF_FIELDS[k]}: {v}' for k, v in details.items() if k in BRIEF_FIELDS)
        parts.append(f'Brief details: {lines}.')
    if flow.beats:
        parts.append('Flow beats: ' + ', '.join(flow.beats) + '.')
    return ' '.join(p for p in parts if p.strip())


def product_prop(brief: Optional[dict]):
    """The product as a world asset, when the brief names one."""
    from .schema import Prop
    details = (brief or {}).get('flow_details') or {}
    name = details.get('product')
    if not name:
        return None
    description = name + (f'. {details["benefit"]}' if details.get('benefit') else '')
    return Prop(id='product', name=name[:160], description=description[:3000])


def catalogue() -> dict:
    """What the new-project picker shows: pipelines, their flows and fields."""
    return {
        'families': [{'id': i, 'label': l, 'description': d} for i, l, d in FAMILIES],
        'flows': [{'id': f.id, 'label': f.label, 'family': f.family, 'description': f.description,
                   'film_type': f.film_type, 'aspect_ratio': f.aspect_ratio,
                   'default_duration_s': f.default_duration_s, 'beats': list(f.beats),
                   'fields': [{'id': k, 'label': BRIEF_FIELDS[k]} for k in f.brief_fields]}
                  for f in FLOWS.values()],
        'default': FILM,
    }


def crew_options(brief: Optional[dict]) -> dict:
    """MovieCrew keyword arguments for this brief's pipeline."""
    flow = of_brief(brief)
    return {'min_shot_s': flow.min_shot_s, 'max_shot_s': flow.max_shot_s, 'aspect_ratio': flow.aspect_ratio}
