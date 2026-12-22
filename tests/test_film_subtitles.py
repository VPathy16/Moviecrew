"""Subtitles for a film come from the spoken line of the shot each clip plays."""
from types import SimpleNamespace

from moviecrew.portal import overlays
from moviecrew.portal.film_workflow import story_shot_of_media
from moviecrew.sequence import Clip, FrameRate, Sequence, Take


def clip(id, frames, story=''):
    return Clip(id, (Take('m-' + id, 0, frames),), story_shot=story)


def test_each_clip_shows_its_line_and_neighbours_with_one_line_share_it():
    lines = {'s1': SimpleNamespace(spoken_line='Chai, please.'), 's2': SimpleNamespace(spoken_line=''),
             's3': SimpleNamespace(spoken_line='It is raining again.')}
    sequence = Sequence(rate=FrameRate(24, 1), primary=(clip('a', 48, 's1'), clip('b', 24, 's1'), clip('c', 24, 's2'),
                                                        clip('d', 24), clip('e', 48, 's3')))
    overlay = overlays.film_subtitles(sequence, lambda c: lines.get(c.story_shot))
    assert overlay['captions'] == [{'start': 0.0, 'end': 3.0, 'text': 'Chai, please.'},
                                   {'start': 5.0, 'end': 7.0, 'text': 'It is raining again.'}]
    assert '00:00:05,000 --> 00:00:07,000' in overlays.srt(overlay)
    assert overlays.film_subtitles(sequence, lambda c: None) is None


def test_an_extension_plays_no_shot_until_someone_says_which():
    assert story_shot_of_media({'shot_id': 's1'}) == 's1'
    assert story_shot_of_media({'shot_id': 's1', 'extension': {'direction': 'after'}}) == ''
    assert story_shot_of_media({'shot_id': 's1', 'connect_of': {'before_clip_id': 'a'}}) == ''
    assert story_shot_of_media(None) == ''
