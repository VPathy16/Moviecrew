"""MovieCrew as an MCP server: the protocol, the tools against the real studio API, and the spending rules."""
import io
import json

import pytest
from fastapi.testclient import TestClient

from moviecrew import mcp_server
from moviecrew.mcp_server import Budget, Server, Studio, ToolError, Tools
from moviecrew.portal import app as portal


def rpc(server, method, params=None, ident=1):
    return server.handle({'jsonrpc': '2.0', 'id': ident, 'method': method, 'params': params or {}})


def call(server, name, **arguments):
    result = rpc(server, 'tools/call', {'name': name, 'arguments': arguments})['result']
    text = result['content'][0]['text']
    return (None, text) if result['isError'] else (json.loads(text), None)


# ---- protocol ---------------------------------------------------------------------


def offline_server(budget=None):
    def nowhere(method, path, body):
        raise AssertionError(f'unexpected studio call: {method} {path}')
    return Server(Tools(Studio('http://studio.test', nowhere), budget or Budget(0)))


def test_initialize_lists_tools_and_answers_ping():
    server = offline_server()
    hello = rpc(server, 'initialize', {'protocolVersion': '2025-03-26', 'capabilities': {}, 'clientInfo': {'name': 't', 'version': '1'}})['result']
    assert hello['protocolVersion'] == '2025-03-26'
    assert hello['capabilities'] == {'tools': {'listChanged': False}}
    assert hello['serverInfo']['name'] == 'moviecrew'
    # A version this server does not speak is answered with one it does.
    assert rpc(server, 'initialize', {'protocolVersion': '1999-01-01'})['result']['protocolVersion'] in mcp_server.PROTOCOL_VERSIONS
    assert rpc(server, 'ping')['result'] == {}
    tools = rpc(server, 'tools/list')['result']['tools']
    assert {tool['name'] for tool in tools} >= {'create_film', 'get_film', 'generate_image', 'generate_video', 'add_to_timeline', 'export_film'}
    for tool in tools:
        assert tool['description'] and tool['inputSchema']['type'] == 'object'
        assert set(tool['inputSchema']['required']) <= set(tool['inputSchema']['properties'])
        assert callable(getattr(Tools, tool['name']))


def test_notifications_get_no_answer_and_bad_requests_get_errors():
    server = offline_server()
    assert server.handle({'jsonrpc': '2.0', 'method': 'notifications/initialized'}) is None
    assert rpc(server, 'no/such/method')['error']['code'] == -32601
    assert rpc(server, 'tools/call', {'name': 'rm_rf', 'arguments': {}})['error']['code'] == -32602
    assert server.handle({'id': 1, 'method': 'ping'})['error']['code'] == -32600
    assert server.handle('hello')['error']['code'] == -32600


def test_arguments_are_checked_before_the_studio_is_asked():
    server = offline_server()  # any studio call would fail the test
    assert 'needs film_id' in call(server, 'get_film')[1]
    assert 'does not take bogus' in call(server, 'get_film', film_id='x', bogus=1)[1]
    assert 'must be a string' in call(server, 'get_film', film_id=7)[1]
    assert 'must be a number' in call(server, 'generate_image', film_id='x', shot_id='y', max_cost_usd='lots')[1]


def test_stdio_speaks_one_json_message_per_line():
    lines = [json.dumps({'jsonrpc': '2.0', 'id': 1, 'method': 'ping'}), '', 'not json',
             json.dumps({'jsonrpc': '2.0', 'method': 'notifications/initialized'}),
             json.dumps({'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'})]
    out = io.StringIO()
    mcp_server.serve_stdio(offline_server(), io.StringIO('\n'.join(lines) + '\n'), out)
    answers = [json.loads(line) for line in out.getvalue().splitlines()]
    assert [answer.get('id') for answer in answers] == [1, None, 2]
    assert answers[1]['error']['code'] == -32700


# ---- spending ----------------------------------------------------------------------


def test_free_work_needs_no_budget_and_paid_work_needs_both_a_budget_and_a_ceiling(tmp_path):
    none = Budget(0, tmp_path / 'ledger.json')
    assert none.approve(0.0, None, 'This image') == 0.0
    with pytest.raises(ToolError, match=r'estimated at \$0\.40.*max_cost_usd'):
        none.approve(0.40, None, 'This image')
    with pytest.raises(ToolError, match='budget is left'):
        none.approve(0.40, 1.00, 'This image')

    some = Budget(1.00, tmp_path / 'ledger.json')
    with pytest.raises(ToolError, match='above the max_cost_usd'):
        some.approve(0.40, 0.10, 'This image')
    assert some.approve(0.40, 0.50, 'This image') == 0.40
    some.record(0.40, 'image', 'film')
    some.record(0.40, 'image', 'film')
    assert some.summary()['remaining_usd'] == pytest.approx(0.20)
    with pytest.raises(ToolError, match=r'\$0\.20 of the \$1\.00 budget is left'):
        some.approve(0.40, 0.50, 'This image')
    # The total survives a restart.
    assert Budget(1.00, tmp_path / 'ledger.json').spent == pytest.approx(0.80)


def test_an_unknown_price_is_counted_at_the_ceiling_the_caller_named(tmp_path):
    budget = Budget(5, tmp_path / 'ledger.json')
    with pytest.raises(ToolError, match='has no estimate'):
        budget.approve(None, None, 'This video')
    assert budget.approve(None, 2.0, 'This video') == 2.0
    with pytest.raises(ToolError, match='budget is left'):
        budget.approve(None, 6.0, 'This video')


def test_a_damaged_ledger_stops_paid_work_instead_of_resetting_to_zero(tmp_path):
    ledger = tmp_path / 'ledger.json'
    ledger.write_text('{not json')
    with pytest.raises(ToolError, match='could not be read'):
        Budget(10, ledger).approve(0.5, 1.0, 'This image')


def paid_studio(calls, video_cost=0.75):
    """A studio whose one shot has an image and whose video model costs money."""
    film = {'project': {'title': 'T', 'scenes': [{'id': 'sc1', 'shots': [{'id': 'sc1-sh1', 'description': 'A door opens', 'duration_s': 6}]}]},
            'plan_progress': {'status': 'complete'}, 'frames': [{'shot_id': 'sc1-sh1', 'version_id': 'v1', 'image_url': '/img'}]}
    models = {'models': [{'id': 'pro/video', 'durations': [5, 10], 'ratios': ['16:9'], 'resolutions': ['720p'], 'audio': True}], 'offline': False}

    def send(method, path, body):
        calls.append((method, path.rsplit('/', 1)[-1]))
        if path.endswith('/video-models'):
            return 200, models
        if path.endswith('/video-estimate'):
            return 200, {'cost': video_cost, 'offline': False}
        if path.endswith('/videos') and method == 'POST':
            return 200, {'id': 'job-1', 'status': 'queued'}
        return 200, film
    return send


def test_a_paid_video_is_not_started_without_approval_and_is_charged_once_started(tmp_path):
    calls = []
    budget = Budget(1.00, tmp_path / 'ledger.json')
    server = Server(Tools(Studio('http://studio.test', paid_studio(calls)), budget))

    estimate, _ = call(server, 'estimate_video', film_id='f', shot_id='sc1-sh1')
    assert estimate['estimated_cost_usd'] == 0.75 and estimate['duration_s'] == 5  # nearest length the model offers
    assert 'estimated at $0.75' in call(server, 'generate_video', film_id='f', shot_id='sc1-sh1')[1]
    assert 'above the max_cost_usd' in call(server, 'generate_video', film_id='f', shot_id='sc1-sh1', max_cost_usd=0.5)[1]
    assert ('POST', 'videos') not in calls and budget.spent == 0

    started, _ = call(server, 'generate_video', film_id='f', shot_id='sc1-sh1', max_cost_usd=0.75)
    assert started['video_id'] == 'job-1' and started['cost_usd'] == 0.75
    assert calls.count(('POST', 'videos')) == 1 and budget.spent == pytest.approx(0.75)
    # The budget is now nearly spent: a second one is refused before anything starts.
    assert 'budget is left' in call(server, 'generate_video', film_id='f', shot_id='sc1-sh1', max_cost_usd=0.75)[1]
    assert calls.count(('POST', 'videos')) == 1


def test_following_the_animatic_needs_a_model_that_can_and_a_finished_preview(tmp_path):
    film = {'project': {'title': 'T', 'scenes': [{'id': 'sc1', 'shots': [{'id': 'sc1-sh1', 'description': 'A door opens', 'duration_s': 5}]}]},
            'plan_progress': {'status': 'complete'}, 'frames': [{'shot_id': 'sc1-sh1', 'version_id': 'v1', 'image_url': '/img'}]}
    base = {'durations': [5], 'ratios': ['16:9'], 'resolutions': ['720p'], 'audio': False}
    state = {'previews': [], 'sent': None}

    def send(method, path, body):
        if path.endswith('/video-models'):
            return 200, {'models': [{'id': 'plain/video', **base, 'camera_reference': False}, {'id': 'ref/video', **base, 'camera_reference': True}], 'offline': False}
        if path.endswith('/video-estimate'):
            return 200, {'cost': 0.0, 'offline': False}
        if path.endswith('/videos') and method == 'POST':
            state['sent'] = body
            return 200, {'id': 'job-1', 'status': 'queued'}
        if path.endswith('/videos'):
            return 200, {'items': state['previews']}
        return 200, film
    server = Server(Tools(Studio('http://studio.test', send), Budget(0, tmp_path / 'ledger.json')))

    assert 'Models that can: ref/video' in call(server, 'estimate_video', film_id='f', shot_id='sc1-sh1', model='plain/video', follow_animatic=True)[1]
    assert 'render_animatic' in call(server, 'estimate_video', film_id='f', shot_id='sc1-sh1', model='ref/video', follow_animatic=True)[1]
    state['previews'] = [{'id': 'old', 'previz': True, 'animatic': 'a', 'shot_id': 'sc1-sh1', 'status': 'complete', 'created': 1},
                         {'id': 'new', 'previz': True, 'animatic': 'b', 'shot_id': 'sc1-sh1', 'status': 'complete', 'created': 2},
                         {'id': 'other-shot', 'previz': True, 'animatic': 'c', 'shot_id': 'sc1-sh9', 'status': 'complete', 'created': 3}]
    assert call(server, 'estimate_video', film_id='f', shot_id='sc1-sh1', model='ref/video', follow_animatic=True)[0]['follows_animatic'] is True
    started, _ = call(server, 'generate_video', film_id='f', shot_id='sc1-sh1', model='ref/video', follow_animatic=True)
    assert started['follows_animatic'] is True and state['sent']['camera_reference_id'] == 'new'
    assert 'not tested' in started['warning']
    call(server, 'generate_video', film_id='f', shot_id='sc1-sh1', model='ref/video')
    assert state['sent']['camera_reference_id'] == ''


def test_video_settings_the_model_cannot_do_are_refused():
    server = Server(Tools(Studio('http://studio.test', paid_studio([])), Budget(0)))
    assert 'not 4K' in call(server, 'estimate_video', film_id='f', shot_id='sc1-sh1', resolution='4K')[1]
    assert 'no shot' in call(server, 'estimate_video', film_id='f', shot_id='nope')[1]
    assert 'No video model' in call(server, 'estimate_video', film_id='f', shot_id='sc1-sh1', model='other/model')[1]


# ---- against the real studio API ------------------------------------------------------


@pytest.fixture
def studio(tmp_path, monkeypatch):
    monkeypatch.setenv('MOVIECREW_PROJECTS_ROOT', str(tmp_path / 'db'))
    monkeypatch.setattr('moviecrew.portal.previz.find_blender', lambda: None)
    for name in ('OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY', 'FAL_KEY'):
        monkeypatch.delenv(name, raising=False)
    client = TestClient(portal.app)

    def send(method, path, body):
        response = client.request(method, path, json=body)
        try:
            return response.status_code, response.json()
        except ValueError:
            return response.status_code, None
    yield Server(Tools(Studio('http://studio.test', send), Budget(0, tmp_path / 'ledger.json'), sleep=lambda s: None)), client


def test_an_agent_can_make_a_whole_film_offline_for_free(studio):
    server, _ = studio
    status, _ = call(server, 'studio_status')
    assert status['spending']['budget_usd'] == 0

    created, _ = call(server, 'create_film', concept='A keeper finds a bottle', demo=True)
    film_id = created['film_id']
    film, _ = call(server, 'get_film', film_id=film_id, wait_s=30)
    assert film['planning']['status'] == 'complete' and film['title']
    shots = [shot['shot_id'] for scene in film['scenes'] for shot in scene['shots']]
    assert shots
    assert any(entry['film_id'] == film_id for entry in call(server, 'list_films')[0]['films'])
    assert call(server, 'list_models', film_id=film_id)[0]['video_provider_connected'] is False

    # No Blender on the test machine: the tool says so instead of failing oddly.
    assert 'Blender' in call(server, 'render_animatic', film_id=film_id)[1]

    # A video starts from the shot's picture, so the picture comes first.
    assert 'generate_image first' in call(server, 'generate_video', film_id=film_id, shot_id=shots[0])[1]
    assert call(server, 'estimate_image', film_id=film_id, shot_id=shots[0])[0]['estimated_cost_usd'] == 0
    image, _ = call(server, 'generate_image', film_id=film_id, shot_id=shots[0])
    assert image['url'].startswith('http://studio.test/api/projects/') and image['cost_usd'] == 0
    assert call(server, 'get_film', film_id=film_id)[0]['scenes'][0]['shots'][0]['image']['image_version_id'] == image['image_version_id']

    assert call(server, 'estimate_video', film_id=film_id, shot_id=shots[0])[0]['estimated_cost_usd'] == 0
    video, _ = call(server, 'generate_video', film_id=film_id, shot_id=shots[0])
    listed = {}
    for _ in range(100):
        listed, _ = call(server, 'list_videos', film_id=film_id, wait_s=1)
        if not listed['still_working']:
            break
    assert listed['videos'][0]['id'] == video['video_id'] and listed['videos'][0]['status'] == 'complete'

    timeline, _ = call(server, 'add_to_timeline', film_id=film_id, video_id=video['video_id'])
    assert [clip['video_id'] for clip in timeline['clips']] == [video['video_id']] and timeline['length_s'] > 0
    clip_id = timeline['clips'][0]['clip_id']
    muted, _ = call(server, 'edit_timeline', film_id=film_id, commands=[{'op': 'set_clip_mute', 'clip_id': clip_id, 'mute': True}])
    assert muted['clips'][0]['muted'] is True and muted['revision'] == timeline['revision'] + 1
    assert 'unknown op' in call(server, 'edit_timeline', film_id=film_id, commands=[{'op': 'explode'}])[1]
    assert 'no video' in call(server, 'add_to_timeline', film_id=film_id, video_id='nope')[1]

    export, _ = call(server, 'export_film', film_id=film_id)
    for _ in range(100):
        listed, _ = call(server, 'list_videos', film_id=film_id, wait_s=1)
        if not listed['still_working']:
            break
    finished = listed['exports'][0]
    assert finished['id'] == export['export_id'] and finished['status'] == 'complete'
    assert finished['url'].endswith('?download=true')
    assert Budget(0, server.tools.budget.ledger).spent == 0


def test_the_studio_serves_the_same_server_over_http(studio):
    _, client = studio
    hello = client.post('/mcp', json={'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'protocolVersion': '2025-06-18'}})
    assert hello.status_code == 200 and hello.json()['result']['serverInfo']['name'] == 'moviecrew'
    listed = client.post('/mcp', json={'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'}).json()['result']['tools']
    assert len(listed) == len(mcp_server.TOOLS)
    assert client.post('/mcp', json={'jsonrpc': '2.0', 'method': 'notifications/initialized'}).status_code == 202
    assert client.get('/mcp').status_code == 405
    # A page on another site cannot drive the studio through someone's browser.
    assert client.post('/mcp', json={'jsonrpc': '2.0', 'id': 3, 'method': 'ping'}, headers={'Origin': 'https://evil.example'}).status_code == 403
    assert client.post('/mcp', json={'jsonrpc': '2.0', 'id': 3, 'method': 'ping'}, headers={'Origin': 'http://testserver'}).status_code == 200
