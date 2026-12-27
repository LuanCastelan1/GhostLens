"""One private QA viewer. Run next to scrcpy-server 5.0.1 with aiortc and aiohttp."""
import asyncio as aio
import logging
logging.basicConfig(level=logging.INFO)
import fractions
import secrets
import struct
import subprocess
from pathlib import Path

import av
from aiohttp import web
from aiortc import (RTCBundlePolicy, MediaStreamTrack, RTCConfiguration, RTCPeerConnection,
                    RTCRtpSender, RTCSessionDescription)

lab = '4c04e0ee-d773-48b3-b684-7f0eefcaf8ba'
node = 'ghostphone-cloud-' + lab.replace('-', '')


def run(*args):
    return subprocess.check_output(args, timeout=10, text=True, stdin=subprocess.DEVNULL).strip()


def device():
    if run('docker','inspect','-f','{{index .Config.Labels "ghostlens.cloud.persona"}}',node) != lab:
        raise RuntimeError('wrong lab')
    addr = run('docker','port',node,'5555/tcp')
    if not addr.startswith('127.0.0.1:') or not 1024 < int(addr.split(':')[1]) != 5555:
        raise RuntimeError('wrong port')
    run('adb','connect',addr)
    return ['adb','-s',addr]


def keyboard_frame(msg):
    # Only plain input and editing keys. Never pass typed data to a shell.
    keys = {'Backspace':67, 'Delete':112, 'Enter':66, 'ArrowLeft':21,
            'ArrowRight':22, 'ArrowUp':19, 'ArrowDown':20, 'Home':122, 'End':123}
    if msg.startswith('key:') and msg[4:] in keys:
        return b''.join(struct.pack('>BBIII', 0, action, keys[msg[4:]], 0, 0) for action in (0,1))
    if msg.startswith('text:') and 5 < len(msg) <= 69 and msg[5:].isprintable():
        data = msg[5:].encode('utf8')
        return struct.pack('>BI', 1, len(data)) + data
    return None


class Stream(MediaStreamTrack):
    fps = 20
    keyboard = None
    kind = 'video'
    reader = writer = proc = port = None
    config = b''

    async def start_capture(self):
        self.capture_rate = self.fps
        self.adb = device()
        key = '%08x' % secrets.randbelow(2**31)
        path = '/data/local/tmp/rtc-' + key + '.jar'
        self.path = path
        run(*self.adb,'push','scrcpy-server',path)
        self.port = run(*self.adb,'forward','tcp:0','localabstract:scrcpy_'+key)
        self.proc = await aio.create_subprocess_exec(
            *self.adb,'shell','CLASSPATH='+path,'app_process','/',
            'com.genymobile.scrcpy.Server','5.0.1','scid='+key,
            'audio=false','control=true','clipboard_autosync=false','tunnel_forward=true','send_dummy_byte=false',
            'send_device_meta=false','cleanup=false',
            f'max_fps={self.capture_rate}','video_bit_rate=2000000','video_codec_options=i-frame-interval=1,repeat-previous-frame-after:long=500000')
        for _ in range(25):
            await aio.sleep(.15)
            self.reader,self.writer = await aio.open_connection('127.0.0.1',int(self.port))
            try:
                self.keyboard_reader,self.keyboard = await aio.open_connection('127.0.0.1',int(self.port))
                if await aio.wait_for(self.reader.readexactly(4),5) != b"h264":
                    raise RuntimeError("expected H.264")
                self.header = await aio.wait_for(self.reader.readexactly(12),5)
                return
            except (aio.IncompleteReadError, ConnectionError):
                self.writer.close()
                if self.keyboard:
                    self.keyboard.close()
                    self.keyboard = None
        raise RuntimeError('capture unavailable')

    attempts = 0
    last_reset = 0
    last_pts = -1

    async def recv(self):
        while self.readyState == 'live':
            try:
                packet = await self.read_packet()
                if packet.pts <= self.last_pts:
                    continue
                self.last_pts = packet.pts
                self.attempts = 0
                pending = getattr(self, 'rate_channel', None)
                if pending and self.capture_rate == self.fps:
                    self.rate_channel = None
                    if pending.readyState == 'open':
                        pending.send(f'fps:{self.fps}')
                return packet
            except (aio.IncompleteReadError, OSError, aio.TimeoutError):
                self.cleanup()
                self.attempts += 1
                if self.attempts > 3:
                    raise
                print("Recuperando captura", self.attempts)
                await aio.sleep(.25 * self.attempts)
        raise ConnectionError('closed')

    async def read_packet(self):
        if not self.reader:
            await self.start_capture()
        while True:
            flags,size = struct.unpack('>QI',self.header or await self.reader.readexactly(12))
            self.header = None
            if flags >> 63:
                if (flags & 0xffffffff,size) != (720,1280):
                    raise RuntimeError('unexpected dimensions')
                continue
            if not 0 < size <= 8388608:
                raise RuntimeError('bad frame')
            data = await self.reader.readexactly(size)
            if flags & (1<<62):
                self.config = data
                continue
            packet = av.Packet((self.config if flags & (1<<61) else b'')+data)
            packet.pts = flags & ((1<<61)-1)
            packet.time_base = fractions.Fraction(1,1000000)
            return packet

    def stop(self):
        super().stop()
        self.cleanup()

    def cleanup(self):
        self.reader = None
        self.config = b''
        if self.keyboard:
            self.keyboard.close()
            self.keyboard = None
        if self.writer:
            self.writer.close()
        if self.port:
            port,self.port = self.port,None
            if self.adb == device():
                run(*self.adb,'forward','--remove','tcp:'+port)
                run(*self.adb,'shell','rm','-f',self.path)


def wake_display():
    # WAKEUP is idempotent. Never toggle power, unlock, or change sleep settings.
    run(*device(), 'shell', 'input', 'keyevent', 'KEYCODE_WAKEUP')


async def offer(request):
    global peer
    desc = await request.json()
    try:
        await aio.to_thread(wake_display)
    except (OSError, RuntimeError, subprocess.SubprocessError):
        raise web.HTTPServiceUnavailable()
    if peer:
        await peer.close()
    peer = pc = RTCPeerConnection(RTCConfiguration(iceServers=[],bundlePolicy=RTCBundlePolicy.MAX_BUNDLE))
    track = Stream()
    fps = desc.pop('fps', 20)
    track.fps = int(fps) if fps in (20, 30, 60) else 20
    pc.addTrack(track)
    trans = pc.getTransceivers()[0]
    trans.setCodecPreferences([c for c in RTCRtpSender.getCapabilities('video').codecs
                               if c.mimeType in ('video/H264','video/rtx')])
    @pc.on('connectionstatechange')
    async def state():
        print(pc.connectionState)
        if pc.connectionState in ('failed','closed'):
            track.stop()
    @pc.on('datachannel')
    def on_channel(channel):
        @channel.on('message')
        async def control(message):
            if pc is not peer or channel.readyState != 'open':
                return
            if message in ('fps:20','fps:30','fps:60'):
                now = aio.get_running_loop().time()
                if now - getattr(track, 'last_switch', -10) < 1 or not track.writer:
                    return
                track.last_switch = now
                track.rate_channel = channel
                track.fps = int(message[4:])
                if track.capture_rate != track.fps:
                    track.writer.close()
                return
            if message == 'wake':
                now = aio.get_running_loop().time()
                if now - getattr(track, 'last_wake', -10) < 1:
                    return
                track.last_wake = now
                try:
                    await aio.to_thread(wake_display)
                    result = 'awake'
                except (OSError, RuntimeError, subprocess.SubprocessError):
                    result = 'wake-error'
                if channel.readyState == 'open':
                    channel.send(result)
                return
            if message == 'ping':
                if channel.readyState == 'open':
                    channel.send('pong')
                return
            if message in ('refresh','test-drop'):
                now = aio.get_running_loop().time()
                if track.writer and now - track.last_reset > 6:
                    track.last_reset = now
                    track.writer.close()
                    channel.send('reset')
                return
            if not track.proc or track.proc.returncode is not None:
                return
            if message in ('volume-up', 'volume-down'):
                key = 'KEYCODE_VOLUME_UP' if message == 'volume-up' else 'KEYCODE_VOLUME_DOWN'
                await aio.to_thread(run, *track.adb, 'shell', 'input', 'keyevent', key)
                return
            if not isinstance(message, str):
                return
            if message.startswith(('key:', 'text:')):
                frame = keyboard_frame(message)
                if not frame or not track.keyboard or track.keyboard.is_closing():
                    return
                if track.keyboard.transport.get_write_buffer_size() < 8192:
                    track.keyboard.write(frame)
                return
            coords = message.split(',')
            if len(coords) not in (2,4) or any(not x.isdecimal() or len(x)>4 or int(x)>=limit
                    for x,limit in zip(coords,[720,1280]*2)):
                return
            args = ['tap',*coords] if len(coords)==2 else ['swipe',*coords,'400']
            await aio.to_thread(run,*track.adb,'shell','input',*args)
            if channel.readyState=='open':
                channel.send('done')
    await pc.setRemoteDescription(RTCSessionDescription(**desc))
    await pc.setLocalDescription(await pc.createAnswer())
    return web.json_response(dict(type='answer',sdp=pc.localDescription.sdp))


async def page(request):
    return web.Response(text=Path('ghostphone-rtc-qa.html').read_text(),content_type='text/html',
                        headers={'Cache-Control':'no-store','Referrer-Policy':'no-referrer'})


async def shutdown(app):
    if peer:
        await peer.close()


peer = None
route = '/' + secrets.token_urlsafe(24)
app = web.Application()
app.router.add_get(route,page)
app.router.add_post(route,offer)
app.on_shutdown.append(shutdown)
if __name__ == '__main__': print('http://127.0.0.1:48176'+route)
if __name__ == '__main__':
    web.run_app(app,host='127.0.0.1',port=48176,access_log=None)
