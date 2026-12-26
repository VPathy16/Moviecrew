"""Put a finished video on the timeline from the server, for clients that may not be open.

The web editor places its own results: it polls the job and inserts the clip
while the page is open. A phone app cannot count on that. A generation takes
minutes and the person locks the phone, so a result that waits for the app
to come back would be lost or placed late against an edit that moved on.

So a video request may carry a `place` instruction (append, or before/after
a clip). When the video finishes, `place` inserts it as a new clip, as one
ordinary revision of the sequence, so it shows in history and undoes like
any other edit. It is opt-in: requests without it are untouched, and the
web editor keeps placing its own.

Placing is idempotent. The new clip's id comes from the video's id, so a
second call (a restart, a resume) finds the clip already there and stops.
A conflicting edit made at the same moment is retried against the latest
revision. If the target clip was deleted meanwhile, the video goes at the
end rather than nowhere.
"""
from __future__ import annotations

import logging
from typing import Literal

from pydantic import BaseModel, Field

log = logging.getLogger(__name__)

ATTEMPTS = 5


class Placement(BaseModel):
    mode: Literal['append', 'after', 'before']
    clip_id: str = Field(default='', max_length=200)


def clip_id_for(item_id: str) -> str:
    return f'gen-{item_id}'


def place(project: str, item: dict) -> None:
    """Insert a finished video as described by `item['place']`; records the outcome on the item."""
    instruction = item.get('place')
    if not instruction or item.get('kind') != 'video' or item.get('status') != 'complete' or not item.get('duration_s'):
        return
    from ..sequence import RESOLUTIONS, SequenceError, apply
    from .film_workflow import put
    from .proxy import proxy_frame_count
    from .sequences import Conflict, bound_problems, commit, current, media_problems

    new_id = clip_id_for(item['id'])
    error = None
    for _ in range(ATTEMPTS):
        base = current(project)
        sequence = base.sequence
        ids = [clip.id for clip in sequence.primary]
        if new_id in ids:
            break
        frames = proxy_frame_count(item['duration_s'], sequence.rate.num, sequence.rate.den)
        mode, target = instruction['mode'], instruction.get('clip_id', '')
        if mode == 'append' or target not in ids:
            index, mode = len(ids), 'append'
        else:
            index = ids.index(target) + (1 if mode == 'after' else 0)
        # An extension starts (or, before a clip, ends) on the frame it was
        # made from, which the film already shows: leave it out of the join.
        head = 1 if mode == 'after' and frames > 2 else 0
        tail = 1 if mode == 'before' and frames - head > 2 else 0
        commands = []
        if not sequence.primary:
            spec = item.get('spec') or {}
            ratio = spec.get('aspect_ratio') if spec.get('aspect_ratio') in ('16:9', '9:16', '1:1') else sequence.canvas.aspect_ratio
            resolution = spec.get('resolution') if spec.get('resolution') in RESOLUTIONS else sequence.canvas.resolution
            commands.append({'op': 'set_canvas', 'aspect_ratio': ratio, 'fit': 'cover', 'resolution': resolution})
        clip = {'id': new_id, 'takes': [{'media_id': item['id'], 'source_in': head, 'source_out': frames - tail}],
                'active': 0, 'mute': False, 'gain_db': 0}
        if item.get('shot_id'):
            clip['story_shot'] = item['shot_id']
        commands.append({'op': 'insert_clip', 'index': index, 'clip': clip})
        try:
            changed = sequence
            for command in commands:
                changed = apply(changed, command)
        except SequenceError as exc:
            error = str(exc)
            break
        problems = bound_problems(changed) or media_problems(project, changed)
        if problems:
            error = '; '.join(problems)
            break
        try:
            commit(project, base.revision, changed, 'commands', commands, None, 'Place generated clip')
        except Conflict:
            continue
        break
    else:
        error = 'The film kept changing while this clip was being placed. Add it from Media.'
    item.update(placed_clip_id=None if error else new_id, place_error=error)
    if error:
        log.warning('could not place %s in %s: %s', item['id'], project, error)
    put(item)
