"""Loopback only. Exchange a single-use HD ticket through the existing gateway."""
import asyncio as aio
import importlib.util
import secrets
import time
from pathlib import Path
from aiohttp import web, ClientSession, ClientTimeout

def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

base = Path(__file__).resolve().parent
gateway = load('gateway', base.parent / 'ghostphone-hd-gateway.py')
rtc = load('rtc', base / 'ghostphone-rtc-qa.py')
assert rtc.lab == gateway.STILL_FRAME_LAB
from collections import defaultdict
from uuid import UUID
import base64, hmac, json
locks = defaultdict(aio.Lock)
sessions = {}
used = {}

def engine(persona):
    # Separate module globals for each device, including peer and ADB target.
    mod=load('rtc',base/'ghostphone-rtc-qa.py')
    if persona=='persona_01':
        def legacy():
            addr='127.0.0.1:5555'
            mod.run('adb','connect',addr)
            return ['adb','-s',addr]
        mod.device=legacy
    else:
        mod.lab=str(UUID(persona))
        mod.node=gateway.worker.phone_name(mod.lab)
    return mod

async def renew(entry):
    if entry['persona']=='persona_01':
        async with ClientSession(timeout=ClientTimeout(total=16)) as client:
            async with client.post('http://127.0.0.1:9090/api/persona/start',json={'persona_id':'persona_01'}) as res:
                if (await res.json(content_type=None)).get('result',{}).get('status')!='started':
                    raise ValueError('unavailable')
        return
    if entry['persona']==rtc.lab:await guard()
    await aio.to_thread(gateway.viewer_lease,entry)

def verify(ticket):
    if not ticket.startswith('legacy.'):return gateway.decode_ticket(ticket)
    _,payload,signature=ticket.split('.')
    expected=base64.urlsafe_b64encode(hmac.digest(gateway.SECRET,('legacy.'+payload).encode(),'sha256')).decode().rstrip('=')
    if not hmac.compare_digest(expected,signature):raise ValueError()
    data=json.loads(base64.urlsafe_b64decode(payload+'='*(-len(payload)%4)))
    if data['aud']!=gateway.ORIGIN or data['persona']!='persona_01' or not time.time()<data['exp']<=time.time()+90:raise ValueError()
    for key,expiry in list(used.items()):
        if expiry<=time.time():del used[key]
    if data['jti'] in used:raise ValueError()
    used[data['jti']]=data['exp']
    return data

async def guard():
    proc = await aio.create_subprocess_exec('bash',str(base/'guard.sh'),'status',
        stdout=aio.subprocess.PIPE,stderr=aio.subprocess.DEVNULL)
    out,_ = await aio.wait_for(proc.communicate(),6)
    if proc.returncode or b'policy drop' not in out:
        raise ValueError('guard')

async def stop(pid):
    old=sessions.pop(pid,None)
    if old and old['engine'].peer:await old['engine'].peer.close()

async def exchange(request):
    if request.headers.get('Origin')!=gateway.ORIGIN:raise web.HTTPForbidden()
    try:
        ticket=(await request.json())['ticket']
        entry=verify(ticket)
        pid=entry['persona']
        async with locks[pid]:
            if pid=='persona_01':
                await renew(entry)
            else:
                if pid==rtc.lab:await guard()
                async with ClientSession(timeout=ClientTimeout(total=18)) as client:
                    async with client.post('http://127.0.0.1:9097/session',
                        headers={'Origin':gateway.ORIGIN},json={'ticket':ticket}) as result:
                        if result.status!=200:raise ValueError()
            await stop(pid)
            session=dict(key=secrets.token_urlsafe(32),entry=entry,engine=engine(pid),expires=time.monotonic()+65)
            sessions[pid]=session
            return web.json_response({'session':session['key']},headers={'Cache-Control':'no-store'})
    except Exception:
        raise web.HTTPForbidden()

async def offer(request):
    if request.headers.get('Origin')!=gateway.ORIGIN:raise web.HTTPForbidden()
    header=request.headers.get('Authorization','')
    match=next(((pid,s) for pid,s in sessions.items() if secrets.compare_digest(header,'Bearer '+s['key'])),None)
    if not match:raise web.HTTPForbidden()
    pid,s=match
    async with locks[pid]:
        if sessions.get(pid) is not s or time.monotonic()>s['expires']:raise web.HTTPForbidden()
        if pid=='persona_01':
            # The orchestrator can accept the wake before Android is ready.
            def booted():
                mod=s['engine']
                try:
                    return mod.run(*mod.device(),'shell','getprop','sys.boot_completed')=='1'
                except (OSError,mod.subprocess.SubprocessError):
                    return False
            if not await aio.to_thread(booted):
                raise web.HTTPServiceUnavailable()
        else:
            await renew(s['entry'])
        s['expires']=time.monotonic()+65
        return await aio.wait_for(s['engine'].offer(request),18)

async def tick(pid):
    async with locks[pid]:
        s=sessions.get(pid)
        if not s:return
        try:
            peer=s['engine'].peer
            if time.monotonic()>s['expires']:await stop(pid)
            elif peer and peer.connectionState=='connected':
                await renew(s['entry'])
                s['expires']=time.monotonic()+65
        except Exception:
            await stop(pid)

async def maintain():
    while True:
        await aio.sleep(12)
        await aio.gather(*(tick(pid) for pid in list(sessions)),return_exceptions=True)

async def lifespan(app):
    task=aio.create_task(maintain())
    yield
    task.cancel()
    await aio.gather(task,return_exceptions=True)
    for pid in list(sessions):await stop(pid)

app=web.Application(client_max_size=65536)
app.cleanup_ctx.append(lifespan)
app.router.add_get('/rtc/',rtc.page)
app.router.add_post('/rtc/session',exchange)
app.router.add_post('/rtc/',offer)
app.router.add_get('/lab/',rtc.page)
app.router.add_post('/lab/session',exchange)
app.router.add_post('/lab/',offer)
web.run_app(app,host='127.0.0.1',port=9098,access_log=None)
