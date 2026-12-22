import importlib
import shutil
import subprocess
import uuid
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from moviecrew import projects
from moviecrew.crew import MovieCrew
from moviecrew.mock import MockLLMClient
from moviecrew.image import MockImageProvider
from moviecrew.studio import StudioSession, Stage
from moviecrew.render import FakeRenderClient
from moviecrew.portal import film_workflow as flow

portal = importlib.import_module('moviecrew.portal.app')

@pytest.fixture
def setup(tmp_path, monkeypatch):
    monkeypatch.setenv('MOVIECREW_PROJECTS_ROOT', str(tmp_path / 'db'))
    fake = FakeRenderClient()
    monkeypatch.setattr(portal, '_render_client', lambda: (fake, None))
    for name in ('film-a', 'film-b'):
        s = StudioSession(name, Stage.SHOT_DEFS, MovieCrew(MockLLMClient()).make('A keeper.'), str(tmp_path/name), MockImageProvider(), backend='mock')
        s.produce()
        projects.save(s)
        portal._sessions[name] = s
    flow.init()
    yield TestClient(portal.app), fake, portal._sessions['film-a'], tmp_path
    portal._sessions.pop('film-a', None)
    portal._sessions.pop('film-b', None)


def request_for(s):
    return dict(request_id=str(uuid.uuid4()), shot_id=s.board[0].shot_id, frame_id=s.board[0].version_id,
                prompt='Gentle motion', model='fake/model', duration_s=1, aspect_ratio='16:9', resolution='480p')


def test_video_ownership_idempotency_and_estimate_no_submission(setup, monkeypatch):
    client, fake, s, _ = setup
    monkeypatch.setattr(flow, 'launch', lambda *args: None)
    req = request_for(s)
    assert client.post('/api/projects/film-a/video-estimate', json=req).status_code == 200
    assert not fake.submitted
    response = client.post('/api/projects/film-a/videos', json=req)
    assert response.status_code == 200
    assert client.post('/api/projects/film-a/videos', json=req).json()['id'] == response.json()['id']
    assert len(client.get('/api/projects/film-a/videos').json()['items']) == 1
    assert client.get('/api/projects/film-b/videos').json()['items'] == []
    assert client.get('/api/projects/film-b/film-media/'+req['request_id']).status_code == 404
    assert client.post('/api/projects/film-b/videos', json=req).status_code == 400
    assert client.put('/api/projects/film-b/cut', json={'clips':[{'video_id':req['request_id'],'end':1}]}).status_code == 404


def test_uncertain_submission_is_never_retried(setup, monkeypatch):
    _, fake, _, _ = setup
    item = dict(id=str(uuid.uuid4()),project='film-a',kind='video',status='submitting',backend='fake')
    flow.put(item)
    launches=[]
    monkeypatch.setattr(flow,'launch',lambda *args: launches.append(args))
    flow.recover()
    assert flow.get('film-a',item['id'])['status']=='uncertain'
    assert not launches and not fake.submitted


@pytest.mark.skipif(not shutil.which('ffmpeg') or not shutil.which('ffprobe'), reason='ffmpeg required')
def test_offline_video_cut_export_and_reopen(setup, monkeypatch):
    client, _, s, _ = setup
    monkeypatch.setattr(flow,'launch',lambda *args: None)
    req=request_for(s)
    response=client.post('/api/projects/film-a/videos',json=req)
    assert response.status_code==200
    flow.work('film-a', req['request_id'])
    video=flow.get('film-a',req['request_id'])
    assert video['status']=='complete', video.get('error')
    assert video['offline']
    listed=client.get('/api/projects/film-a/videos').json()['items']
    assert listed[0]['width'] and listed[0]['height']
    cut={'clips':[{'video_id':video['id'],'start':0,'end':.5,'mute':True},{'video_id':video['id'],'start':.2,'end':.8,'mute':False}], 'aspect_ratio':'9:16'}
    assert client.put('/api/projects/film-a/cut',json=cut).status_code==200
    bad={**cut,'clips':[{'video_id':video['id'],'start':1,'end':.5}]}
    assert client.put('/api/projects/film-a/cut',json=bad).status_code==400
    export=client.post('/api/projects/film-a/exports').json()
    flow.work('film-a',export['id'])
    completed=flow.get('film-a',export['id'])
    assert completed['status']=='complete',completed.get('error')
    duration,audio,width,height=flow.probe(completed['path'])
    assert .9 < duration < 1.4 and audio
    assert width and height
    portal._sessions.pop('film-a')
    reopened=client.get('/api/projects/film-a/cut').json()
    ids=[c.pop('id') for c in reopened['clips']]
    assert reopened==cut and all(ids) and len(set(ids))==len(ids)
    assert client.get('/api/projects/film-a/film-media/'+export['id']).status_code==200
    assert client.get('/api/projects/film-b/film-media/'+export['id']).status_code==404
    # A silent uploaded video also exports with a synthesized silent audio track.
    silent=Path(completed['path']).with_name('silent.mp4')
    subprocess.run(['ffmpeg','-loglevel','error','-y','-i',video['path'],'-an','-c:v','copy',str(silent)],check=True)
    uploaded=client.post('/api/projects/film-a/shots/'+s.board[0].shot_id+'/upload-video',content=silent.read_bytes())
    assert uploaded.status_code==200
    clip=uploaded.json()
    flow.work('film-a',clip['id'])
    assert flow.get('film-a',clip['id'])['status']=='complete'
    client.put('/api/projects/film-a/cut',json={'clips':[{'video_id':clip['id'],'end':.5}]})
    export2=client.post('/api/projects/film-a/exports').json()
    flow.work('film-a',export2['id'])
    assert flow.get('film-a',export2['id'])['status']=='complete'


def test_video_direction_persists_separately(setup):
    client, _, s, _=setup
    req=request_for(s)
    assert client.put('/api/projects/film-a/video-drafts',json=req).status_code==200
    assert client.get('/api/projects/film-a/video-drafts').json()[req['shot_id']]['prompt']=='Gentle motion'
    assert client.get('/api/projects/film-b/video-drafts').json()=={}
    assert s.draft_prompts.get(req['shot_id'])!='Gentle motion'


@pytest.mark.skipif(not shutil.which('ffmpeg'), reason='ffmpeg required')
def test_resume_known_provider_job_without_resubmitting(setup, monkeypatch):
    client, _, _, tmp = setup
    from moviecrew.render import RenderJob, JobStatus
    sample=tmp/'sample.mp4'
    flow.run_ffmpeg(['-f','lavfi','-i','color=c=blue:s=64x64:r=24','-t','0.25','-c:v','libx264','-pix_fmt','yuv420p',str(sample)])
    class Provider:
        name='test-provider'
        disconnected=True
        def submit(self, *args, **kwargs):
            raise AssertionError('Existing jobs must not be resubmitted')
        def poll(self, job_id):
            assert job_id=='existing-job'
            if self.disconnected:
                raise OSError('temporary connection failure')
            return RenderJob(job_id=job_id,shot_id='sc1-sh1',status=JobStatus.SUCCEEDED,video_url='https://example.test/video',raw={'status':'completed'})
        def fetch(self, job, out):
            shutil.copyfile(sample,out)
            return out
    provider=Provider()
    monkeypatch.setattr(portal,'_render_client',lambda:(provider,None))
    item={'id':str(uuid.uuid4()),'project':'film-a','kind':'video','status':'running','backend':'test-provider','provider_id':'existing-job','model':'test'}
    flow.put(item)
    flow.work('film-a',item['id'])
    assert flow.get('film-a',item['id'])['status']=='waiting'
    provider.disconnected=False
    flow.work('film-a',item['id'])
    assert flow.get('film-a',item['id'])['status']=='complete'
    assert client.get('/api/projects/film-a/film-media/'+item['id']).status_code==200
    assert client.get('/api/projects/film-b/film-media/'+item['id']).status_code==404


def test_unsupported_duration_rejected_before_submission(setup, monkeypatch):
    from dataclasses import replace
    client, fake, s, _ = setup
    caps = fake.capabilities()
    monkeypatch.setattr(fake, 'capabilities', lambda model=None: replace(caps, supported_durations=(5, 6)))
    response = client.post('/api/projects/film-a/videos', json=request_for(s))
    assert response.status_code == 400
    assert '5, 6 seconds' in response.json()['detail']
    assert not fake.submitted


def test_character_mode_uses_only_owned_references_without_frame_anchors(setup, monkeypatch):
    from types import SimpleNamespace
    from moviecrew.render_openrouter import OpenRouterRenderClient
    client, _, s, tmp = setup
    calls=[]
    def transport(method, url, headers, body):
        if url.endswith('/videos/models'):
            return {'data':[{'id':'minimax/hailuo-3','supported_durations':[5],
                             'supported_resolutions':['480p'],'supported_aspect_ratios':['16:9'],
                             'supported_frame_images':['first_frame','last_frame']}]}
        calls.append(body)
        return {'error':'deliberate test rejection', 'status':'failed'}
    provider=OpenRouterRenderClient(transport=transport)
    monkeypatch.setattr(portal,'_render_client',lambda:(provider,None))
    monkeypatch.setattr(flow,'launch',lambda *args:None)
    path=tmp/'character.png'
    path.write_bytes(MockImageProvider._BYTES)
    s.image_references=[{'id':'face','path':str(path),'name':'Face'}]
    req={**request_for(s),'model':'minimax/hailuo-3','duration_s':5,
         'frame_id':'','reference_mode':'character','reference_ids':['face']}
    assert client.post('/api/projects/film-a/video-estimate',json=req).status_code==200
    assert not calls
    for update in ({'reference_ids':['foreign']},{'reference_ids':[]},{'frame_id':s.board[0].version_id}):
        assert client.post('/api/projects/film-a/videos',json={**req,**update}).status_code==400
    result=client.post('/api/projects/film-a/videos',json=req)
    assert result.status_code==200
    assert 'reference_paths' not in result.json()
    uploaded=[]
    class Store:
        serves_public_urls=True
        name='test'
        def put_reference(self,path,key):
            uploaded.append(path)
            return SimpleNamespace(url='https://example.test/character.png')
    monkeypatch.setattr(portal,'_asset_store',lambda:Store())
    flow.work('film-a',req['request_id'])
    assert uploaded==[str(path)]
    assert len(calls)==1
    assert 'frame_images' not in calls[0]
    assert calls[0]['input_references']==[{'type':'image_url','image_url':{'url':'https://example.test/character.png'}}]


def test_canvas_modes_and_sizes_roundtrip(setup, monkeypatch):
    client, _, _, _ = setup
    payload={'clips':[], 'aspect_ratio':'9:16','fit':'cover','resolution':'4K'}
    assert client.put('/api/projects/film-a/cut',json=payload).json()==payload
    assert client.get('/api/projects/film-a/cut').json()==payload
    assert client.put('/api/projects/film-a/cut',json={**payload,'fit':'stretch'}).status_code==422
    assert client.put('/api/projects/film-a/cut',json={**payload,'resolution':'8K'}).status_code==422
    assert client.put('/api/projects/film-a/cut',json={**payload,'resolution':'1440p'}).status_code==200
    assert 'crop=1280:720' in flow.canvas_filter(1280,720,'cover')
    assert 'color=black' in flow.canvas_filter(1280,720,'contain')


def test_cut_clips_get_distinct_stable_ids(setup, monkeypatch):
    client,_,s,_=setup
    monkeypatch.setattr(flow,'launch',lambda *args:None)
    req=request_for(s)
    client.post('/api/projects/film-a/videos',json=req)
    flow.work('film-a',req['request_id'])
    video=flow.get('film-a',req['request_id'])
    # Two clips with the exact same video_id/start/end - a duplicated trim -
    # must still get distinct ids so a later lookup (e.g. Final Edit's
    # "Replace this clip") can tell them apart.
    dup={'video_id':video['id'],'start':0,'end':.5,'mute':False}
    saved=client.put('/api/projects/film-a/cut',json={'clips':[dup,dup],'aspect_ratio':'16:9'}).json()
    ids=[c['id'] for c in saved['clips']]
    assert len(ids)==2 and ids[0] and ids[1] and ids[0]!=ids[1]

    # A client-supplied id is honored and round-trips unchanged.
    tagged={**dup,'id':'my-stable-id'}
    saved=client.put('/api/projects/film-a/cut',json={'clips':[tagged],'aspect_ratio':'16:9'}).json()
    assert saved['clips'][0]['id']=='my-stable-id'
    assert client.get('/api/projects/film-a/cut').json()['clips'][0]['id']=='my-stable-id'


def test_legacy_cut_id_backfill_is_persisted_not_regenerated(setup):
    import json
    client,_,_,_=setup
    flow.init()
    # A cut saved before clip ids existed - written straight into storage,
    # bypassing CutClip's own id default, the way an actually-old row would
    # look.
    legacy={'clips':[{'video_id':'v1','start':0,'end':1,'mute':False}],'aspect_ratio':'16:9'}
    with flow.db() as conn:
        conn.execute('INSERT INTO film_cuts VALUES (?,?) ON CONFLICT(project) DO UPDATE SET payload=excluded.payload',
                      ('film-a', json.dumps(legacy)))
    first=client.get('/api/projects/film-a/cut').json()['clips'][0]['id']
    second=client.get('/api/projects/film-a/cut').json()['clips'][0]['id']
    # A regenerate job (or anything else) referencing this clip by id must
    # still find it on a later read - reloading the page a second time
    # without an intervening save must not hand out a different id.
    assert first and first==second


@pytest.mark.skipif(not shutil.which('ffmpeg'), reason='ffmpeg required')
def test_enhancement_ownership_payload_resume_and_original_audio(setup, monkeypatch):
    from moviecrew.portal import film_enhance as enhance
    from types import SimpleNamespace
    client, _, s, tmp=setup
    monkeypatch.setattr(flow,'launch',lambda *args:None)
    monkeypatch.setenv('FAL_KEY','test-key-not-real')
    source=tmp/'portrait.mp4'
    flow.run_ffmpeg(['-f','lavfi','-i','color=c=red:s=90x160:r=24','-f','lavfi','-i','sine=frequency=400:sample_rate=48000','-t','0.5','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',str(source)])
    original=dict(id=str(uuid.uuid4()),project='film-a',kind='video',status='complete',shot_id=s.board[0].shot_id,path=str(source),duration_s=.5)
    flow.put(original)
    class Store:
        serves_public_urls=True
        name='test'
        def put_reference(self,path,key):return SimpleNamespace(url='https://v3.fal.media/source.mp4')
    monkeypatch.setattr(portal,'_asset_store',lambda:Store())
    calls=[]
    def queue(url,body=None):
        calls.append((url,body))
        if body:return {'request_id':'remote-1','status_url':'https://queue.fal.run/status','response_url':'https://queue.fal.run/result'}
        if url.endswith('status'):return {'status':'COMPLETED'}
        return {'video':{'url':'https://v3.fal.media/output.mp4'}}
    monkeypatch.setattr(enhance,'queue_request',queue)
    monkeypatch.setattr(enhance,'download',lambda url,path:shutil.copyfile(source,path))
    monkeypatch.setenv('OPENROUTER_API_KEY','test-key-not-real')
    from moviecrew.render_openrouter import OpenRouterRenderClient
    from moviecrew.render import RenderJob, JobStatus
    def flux_call(self, method, path, body=None):
        calls.append((path,body))
        return {'id':'flux-1'}
    monkeypatch.setattr(OpenRouterRenderClient,'_call',flux_call)
    monkeypatch.setattr(OpenRouterRenderClient,'poll',lambda self,job_id:RenderJob(job_id=job_id,shot_id='',status=JobStatus.SUCCEEDED))
    monkeypatch.setattr(OpenRouterRenderClient,'fetch',lambda self,job,path:shutil.copyfile(source,path))
    req={'request_id':str(uuid.uuid4()),'video_id':original['id'],'operation':'upscale','start':0,'end':.5,'factor':2}
    assert client.post('/api/projects/film-b/enhancements',json=req).status_code==404
    res=client.post('/api/projects/film-a/enhancements',json=req)
    assert res.status_code==200
    assert client.post('/api/projects/film-a/enhancements',json=req).json()['id']==req['request_id']
    assert not calls
    flow.work('film-a',req['request_id'])
    done=flow.get('film-a',req['request_id'])
    assert done['status']=='complete',done.get('error')
    assert calls[0][1]=={'model':'black-forest-labs/flux-video-upscale','upscale_factor':2,'creativity':0,'input_references':[{'type':'video_url','video_url':{'url':'https://v3.fal.media/source.mp4'}}]}
    assert client.post('/api/projects/film-a/enhancements',json={**req,'request_id':str(uuid.uuid4()),'factor':4}).status_code==422
    assert flow.probe(done['path'])[1]
    assert flow.get('film-a',original['id'])==original
    assert 'fal_status_url' not in flow.public(done)
    # Resume only polls the original provider job.
    done.update(status='waiting');flow.put(done);calls.clear();flow.work('film-a',done['id'])
    assert not any(body for _,body in calls)
    # Expand sends a video (not an image-generation prompt); centre is composited back.
    req.update(request_id=str(uuid.uuid4()),operation='expand',aspect_ratio='16:9',preserve_center=True)
    client.post('/api/projects/film-a/enhancements',json=req);calls.clear();flow.work('film-a',req['request_id'])
    expanded=flow.get('film-a',req['request_id'])
    assert expanded['status']=='complete',expanded.get('error')
    assert calls[0][1]['aspect_ratio']=='16:9'
    assert '/reframe' in calls[0][0]
    assert flow.probe(expanded['path'])[1]
    import json
    info=json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams','-of','json',expanded['path']]))
    v=next(x for x in info['streams'] if x['codec_type']=='video')
    assert (v['width'],v['height'])==(1280,720)
    # A boundary image is owned by this film and usable as a starting frame.
    frame=client.post('/api/projects/film-a/editor-frame',json={'shot_id':s.board[0].shot_id,'video_id':original['id'],'time_s':.25})
    assert frame.status_code==200
    assert any(v.version_id==frame.json()['frame_id'] for v in s.versions)
    assert client.post('/api/projects/film-b/editor-frame',json={'shot_id':s.board[0].shot_id,'video_id':original['id'],'time_s':.25}).status_code==404


def test_enhance_missing_key_and_unknown_submission(setup, monkeypatch):
    from moviecrew.portal import film_enhance as enhance
    client,_,_,tmp=setup
    monkeypatch.delenv('FAL_KEY',raising=False)
    assert client.get('/api/projects/film-a/enhancement-options').json()['configured'] is False
    monkeypatch.setenv('FAL_KEY','test')
    monkeypatch.setattr(enhance,'queue_request',lambda *args: (_ for _ in ()).throw(AssertionError('must not resubmit')))
    # The common recovery path marks an interrupted enhancement submission uncertain.
    job=dict(id=str(uuid.uuid4()),project='film-a',kind='video',backend='fal-enhance',status='submitting')
    flow.put(job);monkeypatch.setattr(flow,'launch',lambda *args:None);flow.recover()
    assert flow.get('film-a',job['id'])['status']=='uncertain'


@pytest.mark.skipif(not shutil.which('ffmpeg') or not shutil.which('ffprobe'), reason='ffmpeg required')
def test_extensions_use_trimmed_boundaries_and_correct_anchor_positions(setup, monkeypatch):
    import json
    from types import SimpleNamespace
    from moviecrew.render_openrouter import OpenRouterRenderClient
    client, _, s, tmp=setup
    monkeypatch.setattr(flow,'launch',lambda *args:None)
    path=tmp/'48fps.mp4'
    flow.run_ffmpeg(['-f','lavfi','-i','testsrc2=s=96x96:r=48','-t','1','-c:v','libx264','-pix_fmt','yuv420p',str(path)])
    source=dict(id=str(uuid.uuid4()),project='film-a',kind='video',status='complete',shot_id=s.board[0].shot_id,path=str(path),duration_s=1)
    flow.put(source)
    calls=[]
    def transport(method,url,headers,body):
        if url.endswith('/videos/models'):
            return {'data':[{'id':name,'supported_durations':[5],'supported_resolutions':['480p'],
                             'supported_aspect_ratios':['16:9'],'supported_frame_images':positions}
                            for name,positions in [('start-only',['first_frame']),('both',['first_frame','last_frame'])]]}
        calls.append(body)
        return {'status':'failed','error':'deliberate test stop'}
    provider=OpenRouterRenderClient(transport=transport)
    monkeypatch.setattr(portal,'_render_client',lambda:(provider,None))
    class Store:
        serves_public_urls=True
        name='test'
        def put_reference(self,path,key):return SimpleNamespace(url='https://example.test/boundary.png')
    monkeypatch.setattr(portal,'_asset_store',lambda:Store())
    models=client.get('/api/projects/film-a/video-models').json()['models']
    assert models[0]['frame_positions']==['first_frame']
    for direction,position in [('before','last_frame'),('after','first_frame')]:
        trim={'video_id':source['id'],'start':.2,'end':.4,'direction':direction}
        result=client.post('/api/projects/film-a/extension-boundary',json=trim)
        assert result.status_code==200,result.text
        boundary=result.json()
        assert boundary['anchor_position']==position
        from moviecrew.portal.film_enhance import neighbour_suggestion
        suggestion=neighbour_suggestion(s.project,source.get('shot_id'),direction)
        assert {k:boundary.get(k) for k in suggestion}==suggestion
        # The first planned shot: Extend after suggests the second, before has nothing.
        assert bool(boundary.get('suggested_prompt'))==(direction=='after')
        assert not calls  # Boundary preparation must never start paid work.
        frame=next(v for v in s.versions if v.version_id==boundary['frame_id'])
        if direction=='after':
            assert .39 < frame.settings['boundary_time_s'] < .4  # Last 48fps frame, not end - 1/24.
        req={**request_for(s),'model':'both','duration_s':5,'frame_id':boundary['frame_id'],'anchor_position':position}
        expected=[{'type':'image_url','image_url':{'url':'https://example.test/boundary.png'},'frame_type':position}]
        if direction=='before':
            assert client.post('/api/projects/film-a/videos',json={**req,'model':'start-only'}).status_code==400
            assert client.post('/api/projects/film-a/videos',json={**req,'anchor_position':'first_frame'}).status_code==400
            # Providers refuse an ending frame alone ("last_frame requires a
            # first_frame"), so it is refused here before anything is paid for.
            refused=client.post('/api/projects/film-a/videos',json=req)
            assert refused.status_code==400 and 'starting picture' in refused.json()['detail']
            start=client.post('/api/projects/film-a/editor-frame',json={'shot_id':s.board[0].shot_id,'video_id':source['id'],'time_s':0}).json()
            req={**req,'request_id':str(uuid.uuid4()),'shot_id':start['shot_id'],'frame_id':start['frame_id'],'end_frame_id':boundary['frame_id'],'anchor_position':'first_frame'}
            # The boundary is the end: using it as the start is refused.
            assert client.post('/api/projects/film-a/videos',json={**req,'frame_id':boundary['frame_id'],'end_frame_id':start['frame_id']}).status_code==400
            expected=[{'type':'image_url','image_url':{'url':'https://example.test/boundary.png'},'frame_type':'first_frame'},
                      {'type':'image_url','image_url':{'url':'https://example.test/boundary.png'},'frame_type':'last_frame'}]
        created=client.post('/api/projects/film-a/videos',json=req)
        assert created.status_code==200,created.text
        assert created.json()['extension']==trim
        assert client.post('/api/projects/film-a/videos',json=req).json()['id']==req['request_id']
        flow.work('film-a',req['request_id'])
        assert len(calls)==1
        assert calls[0]['frame_images']==expected
        calls.clear()
    assert client.post('/api/projects/film-b/extension-boundary',json=trim).status_code==404
    assert client.post('/api/projects/film-a/extension-boundary',json={**trim,'end':2}).status_code==400


@pytest.mark.skipif(not shutil.which('ffmpeg') or not shutil.which('ffprobe'), reason='ffmpeg required')
def test_connect_bridges_two_clips_with_both_boundary_frames(setup, monkeypatch):
    from types import SimpleNamespace
    from moviecrew.render_openrouter import OpenRouterRenderClient
    client, _, s, tmp = setup
    monkeypatch.setattr(flow, 'launch', lambda *args: None)
    assert len(s.board) >= 2  # the before/after clips below must span two distinct shots
    path = tmp/'48fps.mp4'
    flow.run_ffmpeg(['-f','lavfi','-i','testsrc2=s=96x96:r=48','-t','1','-c:v','libx264','-pix_fmt','yuv420p',str(path)])
    # Two different shots' clips, not two ranges of one shot: connect almost
    # always bridges separate shots, and end_frame resolution must not
    # require it to share req.shot_id with the starting frame.
    source_a = dict(id=str(uuid.uuid4()), project='film-a', kind='video', status='complete', shot_id=s.board[0].shot_id, path=str(path), duration_s=1)
    source_b = dict(id=str(uuid.uuid4()), project='film-a', kind='video', status='complete', shot_id=s.board[1].shot_id, path=str(path), duration_s=1)
    flow.put(source_a); flow.put(source_b)
    calls = []
    def transport(method, url, headers, body):
        if url.endswith('/videos/models'):
            return {'data':[{'id':name,'supported_durations':[5],'supported_resolutions':['480p'],
                             'supported_aspect_ratios':['16:9'],'supported_frame_images':positions}
                            for name,positions in [('start-only',['first_frame']),('both',['first_frame','last_frame'])]]}
        calls.append(body)
        return {'status':'failed','error':'deliberate test stop'}
    provider = OpenRouterRenderClient(transport=transport)
    monkeypatch.setattr(portal, '_render_client', lambda: (provider, None))
    class Store:
        serves_public_urls = True
        name = 'test'
        calls = []
        def put_reference(self, path, key):
            self.calls.append(path)
            return SimpleNamespace(url='https://example.test/before.png' if len(self.calls)==1 else 'https://example.test/after.png')
    monkeypatch.setattr(portal, '_asset_store', lambda: Store())

    before = client.post('/api/projects/film-a/extension-boundary', json={'video_id':source_a['id'],'start':0,'end':.2,'direction':'after'}).json()
    after = client.post('/api/projects/film-a/extension-boundary', json={'video_id':source_b['id'],'start':.2,'end':.4,'direction':'before'}).json()
    assert before['anchor_position']=='first_frame' and after['anchor_position']=='last_frame'
    assert before['shot_id'] != after['shot_id']

    req = {**request_for(s), 'shot_id':before['shot_id'], 'model':'both', 'duration_s':5, 'frame_id':before['frame_id'], 'end_frame_id':after['frame_id'],
           'connect_of':{'before_clip_id':'clip-1','before_video_id':source_a['id'],'before_start':0,'before_end':.2,
                         'after_clip_id':'clip-2','after_video_id':source_b['id'],'after_start':.2,'after_end':.4}}
    # A model that only advertises first_frame cannot bridge two clips.
    assert client.post('/api/projects/film-a/videos', json={**req, 'model':'start-only'}).status_code==400
    assert client.post('/api/projects/film-a/video-estimate', json=req).status_code==200
    created = client.post('/api/projects/film-a/videos', json=req)
    assert created.status_code==200, created.text
    assert created.json()['connect_of']['before_clip_id']=='clip-1' and created.json()['connect_of']['after_clip_id']=='clip-2'
    # Both boundary frames carry extension-boundary metadata (they came
    # through that same endpoint), but a connect job must not also be
    # tagged 'extension' - that would surface a second, misleading
    # "Insert ... source clip" action alongside "Insert between these clips".
    assert created.json()['extension'] is None
    assert 'end_source_path' not in created.json()  # server-side path never leaks to the client
    flow.work('film-a', req['request_id'])
    assert len(calls)==1
    assert calls[0]['frame_images']==[
        {'type':'image_url','image_url':{'url':'https://example.test/before.png'},'frame_type':'first_frame'},
        {'type':'image_url','image_url':{'url':'https://example.test/after.png'},'frame_type':'last_frame'},
    ]
    assert 'input_references' not in calls[0]


def test_text_only_video_has_no_image_inputs(setup, monkeypatch):
    client, fake, s, _ = setup
    monkeypatch.setattr(fake, 'name', 'test-live')
    monkeypatch.setattr(flow, 'launch', lambda *args: None)
    req = {**request_for(s), 'reference_mode':'text', 'frame_id':'', 'reference_ids':[]}
    _, frame, spec, end_frame = flow.prepare('film-a', flow.VideoRequest(**req))
    assert frame is None and end_frame is None and not spec.reference_images and not spec.first_frame and not spec.last_frame
    assert client.post('/api/projects/film-a/video-estimate',json=req).status_code == 200
    assert client.post('/api/projects/film-a/videos',json=req).status_code == 200
    bad={**req,'frame_id':s.board[0].version_id}
    assert client.post('/api/projects/film-a/video-estimate',json=bad).status_code == 400
    assert not fake.submitted


def test_character_guided_extension_preserves_metadata_without_anchor(setup, monkeypatch):
    client,fake,s,root=setup
    monkeypatch.setattr(fake,'name','test-live')
    monkeypatch.setattr(flow,'CHARACTER_VIDEO_MODELS',{'fake/model'})
    monkeypatch.setattr(flow,'launch',lambda *args:None)
    frame=s.versions[0]
    frame.settings['extension']={'direction':'after','video_id':'source','start':0,'end':1}
    path=root/'sheet.png';path.write_bytes(MockImageProvider._BYTES)
    s.image_references.append({'id':'sheet','path':str(path),'media_type':'image/png','name':'Character'})
    req={**request_for(s),'frame_id':frame.version_id,'reference_mode':'character','reference_ids':['sheet']}
    _,_,spec,_=flow.prepare('film-a',flow.VideoRequest(**req))
    assert not spec.first_frame and not spec.last_frame
    result=client.post('/api/projects/film-a/videos',json=req)
    assert result.status_code==200,result.text
    item=flow.get('film-a',req['request_id'])
    assert item['extension']['direction']=='after'
    assert item['reference_ids']==['sheet'] and item['source_path']==''


@pytest.mark.skipif(not shutil.which('ffmpeg'),reason='ffmpeg required')
def test_waveform_extraction_and_silent_clip(setup):
    client,_,s,tmp=setup
    toned=tmp/'toned.mp4'
    flow.run_ffmpeg(['-f','lavfi','-i','color=c=red:s=64x64:r=24','-f','lavfi','-i','sine=frequency=400:sample_rate=48000','-t','0.5','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',str(toned)])
    toned_item=dict(id=str(uuid.uuid4()),project='film-a',kind='video',status='complete',shot_id=s.board[0].shot_id,path=str(toned),duration_s=.5,has_audio=True)
    flow.put(toned_item)
    peaks=client.get('/api/projects/film-a/film-media/'+toned_item['id']+'/waveform').json()['peaks']
    assert peaks and max(peaks)<=1 and min(peaks)>=0

    silent=tmp/'silent.mp4'
    flow.run_ffmpeg(['-f','lavfi','-i','color=c=blue:s=64x64:r=24','-t','0.5','-c:v','libx264','-pix_fmt','yuv420p',str(silent)])
    silent_item=dict(id=str(uuid.uuid4()),project='film-a',kind='video',status='complete',shot_id=s.board[0].shot_id,path=str(silent),duration_s=.5,has_audio=False)
    flow.put(silent_item)
    assert client.get('/api/projects/film-a/film-media/'+silent_item['id']+'/waveform').json()['peaks']==[]
    assert client.get('/api/projects/film-b/film-media/'+toned_item['id']+'/waveform').status_code==404


def test_regenerate_of_round_trips_through_public(setup,monkeypatch):
    client,_,s,_=setup
    monkeypatch.setattr(flow,'launch',lambda *args:None)
    original=request_for(s)
    assert client.post('/api/projects/film-a/videos',json=original).status_code==200
    regen={**request_for(s),'request_id':str(uuid.uuid4()),
           'regenerate_of':{'video_id':original['request_id'],'start':0,'end':1,'clip_id':'clip-a'}}
    result=client.post('/api/projects/film-a/videos',json=regen)
    assert result.status_code==200,result.text
    assert result.json()['regenerate_of']=={'video_id':original['request_id'],'start':0,'end':1,'clip_id':'clip-a'}
    listed={i['id']:i for i in client.get('/api/projects/film-a/videos').json()['items']}
    assert listed[regen['request_id']]['regenerate_of']['video_id']==original['request_id']
    assert listed[regen['request_id']]['regenerate_of']['clip_id']=='clip-a'
    assert listed[original['request_id']]['regenerate_of'] is None


def test_shot_cast_endpoint(setup):
    from moviecrew.portal import world
    client,_,s,_=setup
    world.initialize_sheets(s)
    shot=s.board[0]
    shot_obj=next(sh for scene in s.project.scenes for sh in scene.shots if sh.id==shot.shot_id)
    shot_obj.visible_character_ids=[s.project.bible.characters[0].id]
    chips=client.get('/api/projects/film-a/shots/'+shot.shot_id+'/cast').json()['chips']
    assert any(c['entity_id']==s.project.bible.characters[0].id and c['kind']=='characters' for c in chips)
    assert client.get('/api/projects/film-a/shots/does-not-exist/cast').status_code==404


def test_friendly_provider_error_translates_the_known_seedance_rejection():
    detail = ('POST https://openrouter.ai/api/v1/videos failed (400): '
              '{"error":{"code":"InputImageSensitiveContentDetected.PrivacyInformation",'
              '"message":"The request failed because the input image may contain a real person"}}')
    friendly = flow._friendly_provider_error(detail)
    assert 'real human face' in friendly
    assert 'InputImageSensitiveContentDetected' not in friendly


def test_friendly_provider_error_passes_through_unknown_errors():
    assert flow._friendly_provider_error('the provider had some other problem') == ''


def test_a_video_can_follow_a_camera_preview_as_a_reference_video(setup, monkeypatch):
    """The previz and the storyboard image both travel as references, with no pinned frame."""
    from types import SimpleNamespace
    from moviecrew.render_openrouter import OpenRouterRenderClient
    client, _, s, tmp = setup
    calls = []

    def transport(method, url, headers, body):
        if url.endswith('/videos/models'):
            shared = {'supported_durations': [5], 'supported_resolutions': ['480p'], 'supported_aspect_ratios': ['16:9'],
                      'supported_frame_images': ['first_frame', 'last_frame']}
            return {'data': [{'id': 'takes/video', **shared, 'input_modalities': [{'type': 'text'}, {'type': 'image'}, {'type': 'video'}]},
                             {'id': 'frames/only', **shared, 'input_modalities': ['text', 'image']}]}
        calls.append(body)
        return {'error': 'deliberate test rejection', 'status': 'failed'}
    provider = OpenRouterRenderClient(transport=transport)
    monkeypatch.setattr(portal, '_render_client', lambda: (provider, None))
    monkeypatch.setattr(flow, 'launch', lambda *args: None)
    frame = next(v for v in s.versions if v.version_id == s.board[0].version_id)
    frame.model = 'a/real-image-model'

    models = {m['id']: m for m in client.get('/api/projects/film-a/video-models').json()['models']}
    assert models['takes/video']['camera_reference'] is True and models['frames/only']['camera_reference'] is False

    clip = tmp / 'previz.mp4'
    clip.write_bytes(b'not really a video')
    flow.put({'id': 'pv-1', 'project': 'film-a', 'kind': 'video', 'status': 'complete', 'previz': True, 'path': str(clip), 'duration_s': 5})
    flow.put({'id': 'pv-queued', 'project': 'film-a', 'kind': 'video', 'status': 'queued', 'previz': True})
    flow.put({'id': 'not-previz', 'project': 'film-a', 'kind': 'video', 'status': 'complete', 'path': str(clip), 'duration_s': 5})
    flow.put({'id': 'pv-other', 'project': 'film-b', 'kind': 'video', 'status': 'complete', 'previz': True, 'path': str(clip), 'duration_s': 5})
    req = {**request_for(s), 'model': 'takes/video', 'duration_s': 5, 'resolution': '480p', 'camera_reference_id': 'pv-1'}

    for wrong in ({'camera_reference_id': 'pv-queued'}, {'camera_reference_id': 'not-previz'}, {'camera_reference_id': 'pv-other'},
                  {'camera_reference_id': 'nope'}, {'model': 'frames/only'}, {'anchor_position': 'last_frame'},
                  {'end_frame_id': frame.version_id}):
        refused = client.post('/api/projects/film-a/videos', json={**req, **wrong})
        assert refused.status_code == 400, wrong
    assert client.post('/api/projects/film-a/video-estimate', json=req).status_code == 200
    assert not calls

    made = client.post('/api/projects/film-a/videos', json=req)
    assert made.status_code == 200, made.text
    assert made.json()['camera_reference_id'] == 'pv-1' and 'camera_reference_path' not in made.json()
    assert made.json()['prompt'] == req['prompt']  # the person's words are kept as written

    uploaded = []

    class Store:
        serves_public_urls = True
        name = 'test'

        def put_reference(self, path, key):
            uploaded.append(key)
            return SimpleNamespace(url='https://example.test/' + key)
    monkeypatch.setattr(portal, '_asset_store', lambda: Store())
    flow.work('film-a', req['request_id'])
    assert len(calls) == 1 and len(uploaded) == 2
    body = calls[0]
    assert 'frame_images' not in body
    assert [entry['type'] for entry in body['input_references']] == ['image_url', 'video_url']
    assert body['input_references'][1]['video_url']['url'] == 'https://example.test/films/film-a/previz/pv-1.mp4'
    assert body['prompt'].startswith(req['prompt']) and 'camera rehearsal' in body['prompt']
    assert flow.get('film-a', req['request_id'])['input_evidence'] == {'mode': 'shot', 'frame_images': 0, 'input_references': 1, 'reference_videos': 1}

    # Without a camera preview the same request still pins the storyboard image as the first frame.
    plain = {**req, 'request_id': str(uuid.uuid4()), 'camera_reference_id': ''}
    assert client.post('/api/projects/film-a/videos', json=plain).status_code == 200
    flow.work('film-a', plain['request_id'])
    assert calls[1]['frame_images'][0]['frame_type'] == 'first_frame' and 'input_references' not in calls[1]
    assert 'camera rehearsal' not in calls[1]['prompt']


@pytest.mark.skipif(not shutil.which('ffmpeg') or not shutil.which('ffprobe'), reason='ffmpeg required')
def test_lead_in_start_draws_a_starting_picture_from_the_boundary(setup, monkeypatch):
    client, _, s, tmp = setup
    path = tmp/'clip.mp4'
    flow.run_ffmpeg(['-f','lavfi','-i','testsrc2=s=96x96:r=24','-t','1','-c:v','libx264','-pix_fmt','yuv420p',str(path)])
    source = dict(id=str(uuid.uuid4()), project='film-a', kind='video', status='complete', shot_id=s.board[0].shot_id, path=str(path), duration_s=1)
    flow.put(source)
    after = client.post('/api/projects/film-a/extension-boundary', json={'video_id':source['id'],'start':0,'end':.5,'direction':'after'}).json()
    # Only an Extend before boundary can be drawn towards.
    assert client.post('/api/projects/film-a/lead-in-start', json={'boundary_id':after['frame_id'],'prompt':'She walks in'}).status_code == 400
    before = client.post('/api/projects/film-a/extension-boundary', json={'video_id':source['id'],'start':0,'end':.5,'direction':'before'}).json()
    monkeypatch.delenv('OPENROUTER_API_KEY', raising=False)
    drawn = client.post('/api/projects/film-a/lead-in-start', json={'boundary_id':before['frame_id'],'prompt':'She walks in'})
    assert drawn.status_code == 200, drawn.text
    body = drawn.json()
    assert body['offline'] and body['shot_id'] == before['shot_id']
    frame = next(v for v in s.versions if v.version_id == body['frame_id'])
    assert frame.settings['lead_in_for'] == before['frame_id'] and Path(frame.image_path).is_file()
    assert client.get(body['image_url']).status_code == 200


@pytest.mark.skipif(not shutil.which('ffmpeg') or not shutil.which('ffprobe'), reason='ffmpeg required')
def test_match_faces_redraws_an_extension_frame_that_can_stand_in_for_it(setup, monkeypatch):
    client, _, s, tmp = setup
    path = tmp/'clip.mp4'
    flow.run_ffmpeg(['-f','lavfi','-i','testsrc2=s=96x96:r=24','-t','1','-c:v','libx264','-pix_fmt','yuv420p',str(path)])
    face = tmp/'face.png'
    flow.run_ffmpeg(['-f','lavfi','-i','color=c=red:s=32x32','-frames:v','1',str(face)])
    s.image_references = [{'id': 'face', 'path': str(face), 'name': 'Face'}]
    source = dict(id=str(uuid.uuid4()), project='film-a', kind='video', status='complete', shot_id=s.board[0].shot_id, path=str(path), duration_s=1)
    flow.put(source)
    after = client.post('/api/projects/film-a/extension-boundary', json={'video_id':source['id'],'start':0,'end':.5,'direction':'after'}).json()
    monkeypatch.delenv('OPENROUTER_API_KEY', raising=False)
    # Only this film's references, and only an extension frame.
    assert client.post('/api/projects/film-a/match-faces', json={'boundary_id':after['frame_id'],'reference_ids':['nobody']}).status_code == 400
    assert client.post('/api/projects/film-a/match-faces', json={'boundary_id':'missing','reference_ids':['face']}).status_code == 400
    made = client.post('/api/projects/film-a/match-faces', json={'boundary_id':after['frame_id'],'reference_ids':['face']})
    assert made.status_code == 200, made.text
    body = made.json()
    assert body['offline'] and body['anchor_position'] == 'first_frame' and body['shot_id'] == after['shot_id']
    frame = next(v for v in s.versions if v.version_id == body['frame_id'])
    boundary = next(v for v in s.versions if v.version_id == after['frame_id'])
    assert frame.settings['extension'] == boundary.settings['extension'] and frame.settings['faces_matched_from'] == after['frame_id']
    assert frame.settings['faces_reference_ids'] == ['face'] and Path(frame.image_path).is_file()


def test_models_without_a_starting_frame_are_offered_for_text_and_characters(setup, monkeypatch):
    """Muse Video 2 has no frame support but makes video from text and references; avatar and edit models need other inputs."""
    from moviecrew.render import ShotSpec
    from moviecrew.render_openrouter import OpenRouterRenderClient
    client, _, s, _ = setup
    shared = {'supported_durations': [5], 'supported_resolutions': ['720p'], 'supported_aspect_ratios': ['16:9']}

    def transport(method, url, headers, body):
        return {'data': [{'id': 'meta/muse-video-2', **shared, 'supported_frame_images': [], 'required_input_modalities': ['text'],
                          'input_modalities': [{'type': 'text'}, {'type': 'image'}], 'generate_audio': True},
                         {'id': 'words/only', **shared, 'supported_frame_images': [], 'required_input_modalities': ['text'],
                          'input_modalities': [{'type': 'text'}]},
                         {'id': 'heygen/avatar', **shared, 'supported_frame_images': [], 'required_input_modalities': ['audio']},
                         {'id': 'edit/only', **shared, 'supported_frame_images': [], 'required_input_modalities': ['text', 'video']},
                         {'id': 'frames/model', **shared, 'supported_frame_images': ['first_frame']}]}
    provider = OpenRouterRenderClient(transport=transport)
    monkeypatch.setattr(portal, '_render_client', lambda: (provider, None))
    models = {m['id']: m for m in client.get('/api/projects/film-a/video-models').json()['models']}
    assert set(models) == {'meta/muse-video-2', 'words/only', 'frames/model'}
    muse = models['meta/muse-video-2']
    assert muse['frame_positions'] == [] and muse['character_references'] and muse['picture_as_reference'] and muse['audio_always']
    assert not models['words/only']['picture_as_reference'] and not models['frames/model']['picture_as_reference']

    # An image version is accepted on Muse Video 2: it travels as a reference, not a pinned frame.
    frame = next(v for v in s.versions if v.version_id == s.board[0].version_id)
    frame.model = 'a/real-image-model'
    req = {**request_for(s), 'resolution': '720p', 'duration_s': 5}
    assert client.post('/api/projects/film-a/video-estimate', json={**req, 'model': 'meta/muse-video-2'}).status_code == 200
    assert client.post('/api/projects/film-a/video-estimate', json={**req, 'model': 'words/only'}).status_code == 400

    body = provider.build_request(ShotSpec(shot_id='s', prompt='p', duration_s=5, reference_images=['https://x/frame.png']),
                                  model='meta/muse-video-2')
    assert 'frame_images' not in body and body['input_references'][0]['image_url']['url'] == 'https://x/frame.png'
    assert body['generate_audio'] is True  # Muse refuses generate_audio=false


def test_copy_motion_sends_the_trimmed_clip_next_to_the_characters(setup, monkeypatch):
    """Copy motion: a character clip that follows a film video's movement and camera."""
    from types import SimpleNamespace
    from moviecrew.render_openrouter import OpenRouterRenderClient
    if not shutil.which('ffmpeg'):
        pytest.skip('ffmpeg is needed to trim the motion range')
    client, _, s, tmp = setup
    calls = []
    catalogue = [{'id': 'alibaba/wan-3.0', 'supported_durations': [5], 'supported_resolutions': ['480p'],
                  'supported_aspect_ratios': ['16:9'], 'supported_frame_images': ['first_frame', 'last_frame'],
                  'input_modalities': [{'type': 'text'}, {'type': 'image'}, {'type': 'video'}]},
                 {'id': 'minimax/hailuo-3', 'supported_durations': [5], 'supported_resolutions': ['480p'],
                  'supported_aspect_ratios': ['16:9'], 'supported_frame_images': ['first_frame', 'last_frame'],
                  'input_modalities': [{'type': 'text'}, {'type': 'image'}]}]

    def transport(method, url, headers, body):
        if url.endswith('/videos/models'):
            return {'data': catalogue}
        calls.append(body)
        return {'error': 'deliberate test rejection', 'status': 'failed'}
    monkeypatch.setattr(portal, '_render_client', lambda: (OpenRouterRenderClient(transport=transport), None))
    monkeypatch.setattr(flow, 'launch', lambda *args: None)
    face = tmp / 'character.png'
    face.write_bytes(MockImageProvider._BYTES)
    s.image_references = [{'id': 'face', 'path': str(face), 'name': 'Face'}]
    stunt = tmp / 'stunt.mp4'
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=24', '-t', '6',
                    '-pix_fmt', 'yuv420p', str(stunt)], check=True)
    source_id = str(uuid.uuid4())
    flow.put(dict(id=source_id, project='film-a', kind='video', status='complete', path=str(stunt), duration_s=6.0))
    req = {**request_for(s), 'model': 'alibaba/wan-3.0', 'duration_s': 5, 'frame_id': '', 'reference_mode': 'character',
           'reference_ids': ['face'], 'prompt': 'On a rooftop at dusk',
           'motion_of': {'video_id': source_id, 'start': 0.5, 'end': 5.5}}
    assert client.post('/api/projects/film-a/video-estimate', json=req).status_code == 200
    for update in ({'model': 'minimax/hailuo-3'},                                    # no video input
                   {'reference_mode': 'text', 'reference_ids': []},                   # motion needs characters
                   {'motion_of': {'video_id': 'missing', 'start': 0, 'end': 2}},
                   {'motion_of': {'video_id': source_id, 'start': 2, 'end': 9}},      # past the end
                   {'motion_of': {'video_id': source_id, 'start': 1, 'end': 1.5}}):   # too short
        assert client.post('/api/projects/film-a/videos', json={**req, **update}).status_code == 400, update
    result = client.post('/api/projects/film-a/videos', json=req)
    assert result.status_code == 200
    assert 'motion_source_path' not in result.json()
    uploaded = []

    class Store:
        serves_public_urls = True
        name = 'test'

        def put_reference(self, path, key):
            uploaded.append((path, key))
            return SimpleNamespace(url='https://example.test/' + key.rsplit('/', 1)[-1])
    monkeypatch.setattr(portal, '_asset_store', lambda: Store())
    flow.work('film-a', req['request_id'])
    assert uploaded[0][0] == str(face)
    trimmed = Path(uploaded[1][0])
    assert uploaded[1][1].startswith('films/film-a/motion/') and trimmed != stunt
    length = float(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', str(trimmed)],
                                  capture_output=True, text=True, check=True).stdout)
    assert abs(length - 5.0) < 0.2
    body = calls[0]
    assert 'frame_images' not in body
    assert body['input_references'] == [
        {'type': 'image_url', 'image_url': {'url': 'https://example.test/face.png'}},
        {'type': 'video_url', 'video_url': {'url': f"https://example.test/{req['request_id']}.mp4"}}]
    assert body['prompt'].startswith('On a rooftop at dusk Copy the reference video exactly')


def test_export_settings_quality_and_chained_ai_upscale(setup, monkeypatch):
    from types import SimpleNamespace
    client, _, s, _ = setup
    launched = []
    monkeypatch.setattr(flow, 'launch', lambda project, item_id: launched.append(item_id))
    req = request_for(s)
    client.post('/api/projects/film-a/videos', json=req)
    flow.work('film-a', req['request_id'])
    video = flow.get('film-a', req['request_id'])
    client.put('/api/projects/film-a/cut', json={'clips': [{'video_id': video['id'], 'start': 0, 'end': .5}], 'aspect_ratio': '16:9'})
    # No settings: the old request still works and means standard quality, no upscale.
    plain = client.post('/api/projects/film-a/exports').json()
    assert plain['settings'] == {'quality': 'standard', 'upscale': None, 'subtitles': False}
    assert client.post('/api/projects/film-a/exports', json={'quality': 'ultra'}).status_code == 422
    # Upscale is refused up front when OpenRouter isn't connected.
    monkeypatch.delenv('OPENROUTER_API_KEY', raising=False)
    refused = client.post('/api/projects/film-a/exports', json={'quality': 'best', 'upscale': {'factor': 2}})
    assert refused.status_code == 400 and 'OpenRouter' in refused.json()['detail']
    monkeypatch.setenv('OPENROUTER_API_KEY', 'test-key-not-real')
    monkeypatch.setattr(portal, '_asset_store', lambda: SimpleNamespace(serves_public_urls=True, name='test'))
    export = client.post('/api/projects/film-a/exports', json={'quality': 'best', 'upscale': {'factor': 1.5, 'creativity': 1}}).json()
    assert export['settings'] == {'quality': 'best', 'upscale': {'factor': 1.5, 'creativity': 1}, 'subtitles': False}
    flow.work('film-a', export['id'])
    done = flow.get('film-a', export['id'])
    assert done['status'] == 'complete', done.get('error')
    upscale = flow.get('film-a', done['upscaled_id'])
    assert upscale['export_of'] == export['id'] and upscale['source_id'] == export['id']
    assert upscale['enhancement']['factor'] == 1.5 and upscale['enhancement']['creativity'] == 1
    assert upscale['enhancement']['end'] == pytest.approx(done['duration_s'])
    assert done['upscaled_id'] in launched



def test_export_quality_sets_encoder():
    assert flow.EXPORT_QUALITY['best'][1] < flow.EXPORT_QUALITY['high'][1] < flow.EXPORT_QUALITY['standard'][1]
