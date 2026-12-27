"""Private Mac QA launcher. Only serve the lab card and its one running viewer."""
import secrets, sys, subprocess, threading, time
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.request import urlopen, Request
import re

root = Path(__file__).resolve().parent
lab = '4c04e0ee-d773-48b3-b684-7f0eefcaf8ba'
target = None
lock = threading.Lock()
ssh = ['ssh','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=8','root@204.168.235.202']

def start():
    global target
    with lock:
        result = subprocess.run(ssh+['bash -s'], input=(root/'ghostphone-lab-start.sh').read_bytes(),
                                capture_output=True,timeout=115,check=True)
        url=result.stdout.decode().strip()
        if not re.fullmatch(r'http://127[.]0[.]0[.]1:48178/[A-Za-z0-9_-]{32}',url):
            raise ValueError()
        target=url.replace(':48178/',':48188/')
        for _ in range(8):
            try:
                with urlopen(target,timeout=3) as response:
                    if response.status==200:return
            except OSError:time.sleep(1)
        raise OSError()
host = '127.0.0.1:48187'
entry = '/'+secrets.token_urlsafe(24)
token = secrets.token_urlsafe(32)
studio = (root.parent/'public/studio.html').read_text()
card = studio[studio.index('    function hasLabViewer('):studio.index('    async function saveNewAntidetectProfile(')]
page = """<!doctype html><html lang="pt-BR"><meta charset=utf-8>
<meta name="ghostphone-lab" content="%s"><title>GhostPhone · Laboratório</title>
<style>body{background:#090a0d;color:white;font:16px system-ui;margin:8vw auto;max-width:720px;padding:20px}
section{background:#151719;border:1px solid #49523e;border-radius:22px;padding:26px}h3{margin:0;font-size:24px}
p{color:#bdc3c0}button{border:0;background:#bef264;color:#111;font:bold 15px system-ui;padding:12px 16px;border-radius:12px;cursor:pointer}
button:first-of-type{display:none}</style><h1>GhostPhone</h1><div id="grid"></div><p role="status"></p>
<script>
function showToast(message){document.querySelector('[role=status]').textContent=message}
%s
renderCloudPersonaStatus(document.querySelector('#grid'),{id:'%s',name:'Laboratório Play Store',status:'stopped'});
document.querySelector('section p').textContent='Android em nuvem · Tela HD';
</script>""" % (lab,card,lab)

class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def serve(self,post=False):
        if self.headers.get('Host')!=host: return self.send_error(403)
        if self.path==entry and not post:
            self.send_response(303)
            self.send_header('Set-Cookie',f'glqa={token}; SameSite=Strict; HttpOnly; Path=/; Max-Age=10800')
            self.send_header('Location','/ghostphone')
            self.end_headers()
            return
        if 'glqa='+token not in self.headers.get('Cookie','').split('; '):return self.send_error(403)
        mime='text/html; charset=utf-8'
        if self.path=='/ghostphone' and not post: data=page.encode()
        elif self.path=='/wake' and post:
            if self.headers.get('Origin')!='http://'+host:return self.send_error(403)
            try:start()
            except (OSError,ValueError,subprocess.SubprocessError):return self.send_error(503)
            data=b'{}'
            mime='application/json'
        elif self.path=='/lab-viewer' and not post:
            data=(root/'ghostphone-rtc-qa.html').read_bytes()
        elif self.path=='/lab-viewer' and post:
            if self.headers.get('Origin')!='http://'+host:return self.send_error(403)
            if not target:return self.send_error(409)
            size=int(self.headers.get('Content-Length',0))
            if not 0<size<65536:return self.send_error(400)
            mime='application/json'
            try:
                with urlopen(Request(target,self.rfile.read(size),{'Content-Type':mime}),timeout=12) as response:
                    data=response.read()
            except OSError:return self.send_error(503)
        else:return self.send_error(404)
        self.send_response(200)
        self.send_header('Content-Type',mime)
        self.send_header('Cache-Control','no-store')
        self.send_header('Referrer-Policy','no-referrer')
        self.send_header('X-Frame-Options','DENY')
        self.end_headers()
        self.wfile.write(data)
    def do_GET(self):self.serve()
    def do_POST(self):self.serve(True)

server=ThreadingHTTPServer(('127.0.0.1',48187),Handler)
import plistlib
link=Path(sys.argv[1])
with link.open('wb') as f:plistlib.dump({'URL':'http://'+host+entry},f)
forward=(root/'ghostphone-qa-viewer-link.sh').read_text().replace('48185','48188').replace('48176','48178')
proc=subprocess.Popen(['bash','-c',forward,'link',ssh[-1]],start_new_session=True)
try:server.serve_forever()
finally:
    import os,signal
    if proc.poll() is None:os.killpg(proc.pid,signal.SIGTERM)
