"""Shots carry spoken lines in the film's language."""
from dataclasses import asdict

from moviecrew.agents import CinematographerAgent, PrompterAgent
from moviecrew.brief import BriefedLLM
from moviecrew.crew import _shot_from_raw
from moviecrew.mock import MockLLMClient
from moviecrew.projects import _shot_from_stored
from moviecrew.schema import normalize_dialogue


def test_dialogue_is_normalized_leniently():
    raw = [{'speaker': 'ch1', 'line': ' Vanakkam '}, {'character': 'Arjun', 'text': 'Enna?'},
           'Just a line', {'speaker': 'x', 'line': ''}, 7, None]
    assert normalize_dialogue(raw) == [{'speaker': 'ch1', 'line': 'Vanakkam'},
                                       {'speaker': 'Arjun', 'line': 'Enna?'},
                                       {'speaker': '', 'line': 'Just a line'}]
    assert normalize_dialogue('not a list') == []


def test_cinematographer_dialogue_survives_to_the_stored_shot_and_back():
    shot = _shot_from_raw({'id': 's1', 'scene_id': 'sc1', 'description': 'd', 'duration_s': 6,
                           'dialogue': [{'speaker': 'ch1', 'line': 'நான் இங்கே இருக்கிறேன்'}]})
    assert shot.dialogue == [{'speaker': 'ch1', 'line': 'நான் இங்கே இருக்கிறேன்'}]
    assert _shot_from_stored(asdict(shot)).dialogue == shot.dialogue


def test_old_shots_without_dialogue_still_load():
    shot = _shot_from_raw({'id': 's1', 'scene_id': 'sc1', 'description': 'd', 'duration_s': 6})
    assert shot.dialogue == []


def test_the_crew_is_asked_for_dialogue_in_the_film_language():
    assert '"dialogue": [{"speaker": str, "line": str}]' in CinematographerAgent.system_prompt
    assert 'film_brief language' in CinematographerAgent.system_prompt
    assert 'dialogue' in PrompterAgent(MockLLMClient()).system_prompt
    seen = {}

    class Spy(MockLLMClient):
        def complete_json(self, *, task, system, user):
            seen['system'] = system
            return super().complete_json(task=task, system=system, user=user)
    BriefedLLM(Spy(), {'language': 'Tamil'}).complete_json(task='cinematographer', system='S', user='{}')
    assert 'dialogue field' in seen['system'] and 'Do not invent dialogue' not in seen['system']
