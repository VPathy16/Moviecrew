"""Shot sequences carry concrete detail: dialogue, setting, blocking, and a
handoff between scenes, and Extend suggests the neighbouring planned shot."""
import copy
import json

from moviecrew.agents import CinematographerAgent, PrompterAgent, WriterAgent
from moviecrew.crew import MovieCrew
from moviecrew.llm import LLMClient
from moviecrew.mock import _RESPONSES
from moviecrew.portal.film_enhance import neighbour_suggestion
from moviecrew.schema import Bible, Project, RenderPlan, Scene, Shot, ShotIntent
from moviecrew.story_direction import check_sequence


def _shot(sid, scene, *, entry=None, exit=None, line='', speaker='', transition='cut', cut_reason=''):
    return {'id': sid, 'scene_id': scene, 'description': f'{sid} description', 'duration_s': 6,
            'story_contract_version': 1, 'purpose': 'p', 'action': f'{sid} action',
            'entry_state': entry or {'meera.hand': 'empty'}, 'exit_state': exit or {'meera.hand': 'empty'},
            'transition': transition, 'cut_reason': cut_reason, 'spoken_line': line, 'speaker_id': speaker}


class ScriptedLLM(LLMClient):
    def __init__(self, *, drop_line=False):
        self.calls = []
        self.drop_line = drop_line

    def complete_json(self, *, task, system, user):
        self.calls.append((task, json.loads(user)))
        if task == 'writer':
            return {'scenes': [
                {'id': 's1', 'slug': 'stall', 'title': 'Stall', 'summary': 'Meera laughs, eating a bun.',
                 'location_id': 'loc1', 'character_ids': ['ch1'], 'setting': 'Night, heavy rain',
                 'blocking': 'Meera at the awning edge holding a bun', 'mood_note': 'stray key',
                 'dialogue': [{'character_id': 'ch1', 'line': 'This tea is perfect.'}, 'not a line', {'line': ' '}]},
                {'id': 's2', 'slug': 'argue', 'title': 'Argue', 'summary': 'Meera grips his sleeve.',
                 'location_id': 'loc1', 'character_ids': ['ch1'], 'setting': 'Night, heavy rain',
                 'blocking': 'Meera beside the bench', 'dialogue': [
                     {'character_id': 'ch1', 'line': 'Amma is still waiting at the hospital.'}]},
            ]}
        if task == 'cinematographer':
            scene = json.loads(user)['scene']['id']
            if scene == 's1':
                return {'shots': [_shot('s1-a', 's1', exit={'meera.hand': 'holding bun'},
                                        line='This tea is perfect.', speaker='ch1')]}
            line = '' if self.drop_line else 'Amma is still waiting at the hospital!'
            return {'shots': [_shot('s2-a', 's2', entry={'meera.hand': 'holding bun'}, line=line, speaker='ch1')]}
        if task == 'prompter':
            shot = json.loads(user)['shot']['id']
            return {'prompts': [{'shot_id': shot, 'prompt': f'prompt for {shot}', 'negative_prompt': ''}]}
        if task == 'editor':
            return {'order': ['s1-a', 's2-a'], 'chains': [['s1-a'], ['s2-a']]}
        return copy.deepcopy(_RESPONSES[task])


def test_writer_and_shot_planner_ask_for_concrete_detail_and_dialogue():
    assert '"dialogue": [{"character_id": str, "line": str}]' in WriterAgent.system_prompt
    assert 'setting' in WriterAgent.system_prompt and 'blocking' in WriterAgent.system_prompt
    assert '"spoken_line": str, "speaker_id": str' in CinematographerAgent.system_prompt
    assert 'previous_scene_ending' in CinematographerAgent.system_prompt
    assert 'says exactly those words' in PrompterAgent(ScriptedLLM()).system_prompt


def test_each_scene_is_planned_knowing_its_neighbours():
    llm = ScriptedLLM()
    project = MovieCrew(llm).make('concept')
    cine = [payload for task, payload in llm.calls if task == 'cinematographer']
    assert 'previous_scene_ending' not in cine[0]
    assert cine[0]['next_scene']['setting'] == 'Night, heavy rain'
    assert cine[1]['previous_scene_ending']['exit_state'] == {'meera.hand': 'holding bun'}
    assert cine[1]['previous_scene_ending']['scene_id'] == 's1'
    assert 'next_scene' not in cine[1]

    first, second = project.scenes
    assert first.setting == 'Night, heavy rain'
    assert first.dialogue == [{'character_id': 'ch1', 'line': 'This tea is perfect.'}]
    shot = second.shots[0]
    assert (shot.spoken_line, shot.speaker_id) == ('Amma is still waiting at the hospital!', 'ch1')
    # A small punctuation difference still counts as the scripted line.
    assert not [f for f in project.render_plan.flags if 'scripted line' in f.message]


def test_a_scripted_line_no_shot_says_is_flagged():
    project = MovieCrew(ScriptedLLM(drop_line=True)).make('concept')
    flags = [f for f in project.render_plan.flags if 'scripted line' in f.message]
    assert [f.target for f in flags] == ['s2']


def test_cross_scene_state_change_warns_but_never_blocks():
    a = Shot(**_shot('a', 's1', exit={'meera.hand': 'holding bun'}))
    b = Shot(**_shot('b', 's2', entry={'meera.hand': 'empty'}))
    flags = check_sequence([a, b], ['a', 'b'], strict=True)
    assert any('previous scene ended' in f.message for f in flags)
    jump = Shot(**_shot('b', 's2', entry={'meera.hand': 'empty'}, transition='ellipsis'))
    assert not check_sequence([a, jump], ['a', 'b'], strict=True)


def test_extend_suggests_the_neighbouring_planned_shot():
    shots = [Shot(**_shot(sid, 's1')) for sid in ('one', 'two', 'three')]
    project = Project(title='t', logline='l', bible=Bible(style='', palette='', mood=''),
                      scenes=[Scene(id='s1', slug='s', title='S', summary='', shots=shots)],
                      render_plan=RenderPlan(order=['one', 'three', 'two'],
                                             intents=[ShotIntent(shot_id='three', description='Written prompt', duration_s=6)]))
    assert neighbour_suggestion(project, 'one', 'after') == {'suggested_shot_id': 'three', 'suggested_prompt': 'Written prompt'}
    assert neighbour_suggestion(project, 'two', 'before') == {'suggested_shot_id': 'three', 'suggested_prompt': 'Written prompt'}
    assert neighbour_suggestion(project, 'three', 'after')['suggested_prompt'] == 'two description'
    assert neighbour_suggestion(project, 'one', 'before') == {}
    assert neighbour_suggestion(project, 'two', 'after') == {}
    assert neighbour_suggestion(project, None, 'after') == {}
