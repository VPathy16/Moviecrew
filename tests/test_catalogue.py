"""The phone app's catalogue: genres, formats, director styles and tier prices."""
import importlib

from fastapi.testclient import TestClient

from moviecrew import catalogue, formats

portal = importlib.import_module('moviecrew.portal.app')


def test_ids_are_unique_and_references_resolve():
    for items in (catalogue.GENRES, catalogue.FORMATS, catalogue.TIERS, catalogue.DIRECTOR_STYLES):
        ids = [i.id for i in items]
        assert len(ids) == len(set(ids))
    genres = {g.id for g in catalogue.GENRES}
    tiers = {t.id for t in catalogue.TIERS}
    for style in catalogue.DIRECTOR_STYLES:
        assert style.tier in tiers
        assert set(style.suits) <= genres
    for f in catalogue.FORMATS:
        assert f.flow in formats.FLOWS


def test_every_genre_has_styles_that_suit_it():
    for g in catalogue.GENRES:
        assert any(g.id in d.suits for d in catalogue.DIRECTOR_STYLES), g.id


def test_live_price_read_from_each_sku_shape():
    indie, studio, blockbuster = catalogue.TIERS
    assert catalogue.usd_per_second(indie, {'pricing_skus': {'duration_seconds_720p': '0.1'}}) == (0.1, True)
    assert catalogue.usd_per_second(blockbuster, {'pricing_skus': {
        'duration_seconds_with_audio': '0.40', 'duration_seconds_without_audio': '0.20'}}) == (0.4, True)
    assert catalogue.usd_per_second(studio, {'pricing_skus': {'cents_per_second_output_1080p': '28'}}) == (0.28, True)
    # Per-token pricing is not converted: the fallback stands, marked as such.
    assert catalogue.usd_per_second(indie, {'pricing_skus': {'video_tokens': '0.000007'}}) == (indie.fallback_usd_per_second, False)
    assert catalogue.usd_per_second(indie, None) == (indie.fallback_usd_per_second, False)


def test_tiers_cost_more_as_they_go_up():
    prices = [t.fallback_usd_per_second for t in catalogue.TIERS]
    assert prices == sorted(prices) and len(set(prices)) == len(prices)


def test_catalogue_endpoint_lists_everything_with_prices():
    data = TestClient(portal.app).get('/api/catalogue').json()
    assert [g['id'] for g in data['genres']][:3] == ['action', 'comedy', 'drama']
    assert {f['id'] for f in data['formats']} == {'feature', 'short', 'series', 'microdrama'}
    assert all(t['usd_per_second'] > 0 for t in data['tiers'])
    assert len(data['director_styles']) == 12


def test_plan_with_catalogue_choice_sets_the_brief(tmp_path, monkeypatch):
    monkeypatch.setenv('MOVIECREW_PROJECTS_ROOT', str(tmp_path))
    monkeypatch.setattr(portal.threading, 'Thread', lambda **kw: type('T', (), {'start': lambda self: None})())
    client = TestClient(portal.app)
    choice = {'genre': 'romance', 'format': 'microdrama', 'director': 'golden-romance'}
    response = client.post('/api/plan', json={'concept': 'Two strangers share an umbrella', 'backend': 'mock',
                                              'catalogue': choice})
    brief = portal._sessions.pop(response.json()['session_id']).creative_brief
    assert brief['flow'] == 'micro_drama' and brief['genre'] == 'Romance'
    assert brief['catalogue'] == choice
    assert brief['director_style'].startswith('Golden Romance:')
    assert brief['video_model'] == 'alibaba/wan-3.0'
    bad = client.post('/api/plan', json={'concept': 'x', 'backend': 'mock',
                                         'catalogue': {**choice, 'director': 'james-cameron'}})
    assert bad.status_code == 400 and 'james-cameron' in bad.text
