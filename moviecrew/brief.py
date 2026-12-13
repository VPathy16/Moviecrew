"""Carry the opening film brief to every creative crew role."""
import json
from .llm import LLMClient


# Roles that already receive the world they need in their own payload, so
# the whole approved cast and world is not sent again: the Prompt artist's
# context carries `world_descriptors` filtered to its scene, and the Editor
# orders shots without needing descriptions of people and places. Sending the
# full world to every one of those calls was most of a film's planning cost.
_WORLD_IN_CONTEXT = frozenset({'prompter', 'editor'})


def scene_world(world, scene):
    """The approved world narrowed to one scene: its characters, its location, every prop."""
    if not isinstance(world, dict) or not isinstance(scene, dict):
        return world
    characters = set(scene.get('character_ids') or [])
    location = scene.get('location_id')
    narrowed = dict(world)
    narrowed['characters'] = [c for c in world.get('characters', []) if isinstance(c, dict) and c.get('id') in characters]
    narrowed['locations'] = [l for l in world.get('locations', []) if isinstance(l, dict) and l.get('id') == location]
    return narrowed


class BriefedLLM(LLMClient):
    def __init__(self, client, brief, world=None):
        self.client = client
        self.brief = brief
        self.world = world

    def _world_for(self, task, payload):
        if self.world is None or task in _WORLD_IN_CONTEXT:
            return None
        if task == 'cinematographer':
            return scene_world(self.world, payload.get('scene'))
        return self.world

    def complete_json(self, *, task, system, user):
        payload = json.loads(user)
        payload['film_brief'] = self.brief
        world = self._world_for(task, payload)
        if world is not None:
            payload['approved_cast_and_world'] = world
        instructions = (
            '\nUse film_brief as the shared creative brief for your role. Respect its '
            'film type, genre and language throughout the story and visual decisions. '
            'Write narrative descriptions and any intended dialogue in the requested '
            'language; keep required JSON keys and identifier conventions unchanged. '
            'If the language is No dialogue, use English production descriptions '
            'and plan no spoken dialogue. '
            'Movie references guide tone, pacing and visual qualities; create an '
            'original story rather than reproducing their characters or plot. '
            'Spoken lines go only in a dialogue field when your output schema has '
            'one; do not invent soundtrack or production features your output '
            'schema does not support. Preserve the required output schema.'
        )
        return self.client.complete_json(task=task, system=system+instructions,
                                         user=json.dumps(payload, ensure_ascii=False))
