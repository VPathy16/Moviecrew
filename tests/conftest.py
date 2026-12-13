"""Keep every test out of the real MovieCrew data folder.

Without this, any test that plans a film through the portal without setting
MOVIECREW_PROJECTS_ROOT itself saved it into ~/.moviecrew/projects, so each
test run added dozens of "The Last Lighthouse" films to the user's library.
Tests that set their own folders still win: monkeypatch.setenv in the test
runs after this fixture.
"""
import pytest


@pytest.fixture(autouse=True)
def _isolated_data(tmp_path_factory, monkeypatch):
    base = tmp_path_factory.mktemp('moviecrew-data')
    monkeypatch.setenv('MOVIECREW_PROJECTS_ROOT', str(base / 'projects'))
    monkeypatch.setenv('MOVIECREW_TAKES_ROOT', str(base / 'takes'))
