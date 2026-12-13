"""Versioned planning context. This records intent, not proof of rendered continuity."""
from copy import deepcopy
from dataclasses import asdict
from .schema import ContinuityFlag

COMPILER_VERSION = 'story-direction-v1'


def check_sequence(shots, order, *, strict=True):
    by_id = {s.id:s for s in shots}
    flags = []
    previous = None
    for sid in order:
        shot = by_id[sid]
        if not shot.story_contract_version:
            flags.append(ContinuityFlag(sid, 'warning', 'Legacy shot has no explicit causal direction; review its action and state before generation.'))
        elif previous and previous.story_contract_version and previous.scene_id==shot.scene_id and shot.transition!='ellipsis':
            contradictions = [key for key in shot.entry_state if key in previous.exit_state and previous.exit_state[key]!=shot.entry_state[key]]
            if contradictions:
                message = f'{previous.id} → {sid}: conflicting entry state for {", ".join(contradictions)}; review whether the transition is intentional.'
                if strict:
                    raise ValueError(message)
                flags.append(ContinuityFlag(sid, 'warning', message))
            if previous.action.strip().casefold()==shot.action.strip().casefold():
                flags.append(ContinuityFlag(sid,'warning','Adjacent shots repeat the same action. Check that this is intentional coverage, not a repeated event.'))
        previous = shot
    return flags


PREVIOUS_SHOT_KEYS = ('id', 'scene_id', 'description', 'action', 'framing', 'camera_move',
                      'screen_direction', 'exit_state', 'transition', 'dialogue')
NEXT_SHOT_KEYS = ('id', 'scene_id', 'description', 'action', 'screen_direction', 'entry_state', 'transition')


def editor_scenes(scenes):
    """What the Editor needs to order shots: story beats and each shot's causal state, not its look."""
    keys = ('id', 'description', 'purpose', 'action', 'duration_s', 'entry_state', 'exit_state',
            'screen_direction', 'transition', 'cut_reason')
    out = []
    for scene in scenes:
        data = asdict(scene)
        out.append({**{k: data[k] for k in ('id', 'title', 'summary', 'event', 'goal', 'obstacle', 'turning_point')},
                    'shots': [{k: shot[k] for k in keys} for shot in data['shots']]})
    return out


def prompt_context(shot, scenes, order, bible, title, logline, outline, editorial_notes, world_approved=False):
    by_id = {s.id:s for scene in scenes for s in scene.shots}
    scene = next(s for s in scenes if s.id==shot.scene_id)
    index = order.index(shot.id)
    # The neighbours only need to say how the story arrives and leaves: the
    # whole shot (spec, beats, image prompt, references) is the prompt for
    # another call, and sending it here tripled each prompt's size.
    def adjacent(offset, keys):
        i = index+offset
        if not 0<=i<len(order):
            return None
        neighbour = asdict(by_id[order[i]])
        return {k: neighbour[k] for k in keys if k in neighbour}
    # Descriptors remain separate from execution-time reference resolution. Do not
    # claim that these assets were attached to a provider or visually obeyed.
    assets = bible.to_dict()
    # Who and what is on screen in this shot, when the Cinematographer said so;
    # otherwise everyone in the scene and every prop.
    on_screen = set(shot.visible_character_ids) if shot.visible_character_ids is not None else set(scene.character_ids)
    assets['characters'] = [c for c in assets['characters'] if c['id'] in on_screen]
    assets['locations'] = [l for l in assets['locations'] if l['id']==scene.location_id]
    if shot.visible_prop_ids is not None and 'props' in assets:
        assets['props'] = [p for p in assets['props'] if p['id'] in set(shot.visible_prop_ids)]
    return deepcopy({
        'compiler_version': COMPILER_VERSION,
        'film': {'title':title,'logline':logline,'outline':outline},
        'scene': {k:v for k,v in asdict(scene).items() if k!='shots'},
        'previous_shot': adjacent(-1, PREVIOUS_SHOT_KEYS), 'next_shot': adjacent(1, NEXT_SHOT_KEYS),
        'current_shot': asdict(shot),
        'editorial_note': editorial_notes.get(shot.id,''),
        'world_descriptors': assets,
        'world_approved': world_approved,
        'reference_note':'Planning descriptors only; actual image bindings are resolved at generation time.',
    })
