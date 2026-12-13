"""Planning calls send each role only the context it uses."""
import json
from dataclasses import asdict

from moviecrew.agents import PrompterAgent
from moviecrew.brief import BriefedLLM, scene_world
from moviecrew.llm import LLMClient
from moviecrew.mock import MockLLMClient
from moviecrew.schema import Scene, Shot
from moviecrew.story_direction import editor_scenes

WORLD = {'style': 's', 'characters': [{'id': 'a', 'name': 'A'}, {'id': 'b', 'name': 'B'}],
         'locations': [{'id': 'l1'}, {'id': 'l2'}], 'props': [{'id': 'p1'}]}


class Capture(LLMClient):
    def __init__(self):
        self.users = {}

    def complete_json(self, *, task, system, user):
        self.users[task] = json.loads(user)
        return {}


def test_prompter_and_editor_do_not_get_the_whole_world_again():
    capture = Capture()
    llm = BriefedLLM(capture, {'language': 'English'}, WORLD)
    for task in ('prompter', 'editor', 'writer'):
        llm.complete_json(task=task, system='', user='{}')
    assert 'approved_cast_and_world' not in capture.users['prompter']
    assert 'approved_cast_and_world' not in capture.users['editor']
    assert capture.users['writer']['approved_cast_and_world'] == WORLD
    assert all('film_brief' in u for u in capture.users.values())


def test_cinematographer_gets_only_its_scene_cast_and_location():
    capture = Capture()
    BriefedLLM(capture, {}, WORLD).complete_json(
        task='cinematographer', system='', user=json.dumps({'scene': {'character_ids': ['b'], 'location_id': 'l2'}}))
    world = capture.users['cinematographer']['approved_cast_and_world']
    assert [c['id'] for c in world['characters']] == ['b']
    assert [l['id'] for l in world['locations']] == ['l2']
    assert world['props'] == WORLD['props'] and world['style'] == 's'
    assert scene_world(WORLD, None) == WORLD


def test_prompter_does_not_send_the_current_shot_twice():
    user = json.loads(PrompterAgent(MockLLMClient()).build_user(
        shot={'id': 's1'}, context={'current_shot': {'id': 's1'}, 'scene': {'id': 'x'}}))
    assert user['shot'] == {'id': 's1'} and 'current_shot' not in user['context']


def test_editor_scenes_keep_story_state_and_drop_the_look():
    shot = Shot(id='s1', scene_id='sc', description='d', duration_s=6, image_prompt='long prompt', lens='35mm')
    [scene] = editor_scenes([Scene(id='sc', slug='sc', title='T', summary='S', shots=[shot])])
    assert scene['title'] == 'T' and scene['shots'][0]['id'] == 's1'
    assert 'entry_state' in scene['shots'][0] and 'image_prompt' not in scene['shots'][0] and 'lens' not in scene['shots'][0]
    assert set(asdict(shot)) > set(scene['shots'][0])
