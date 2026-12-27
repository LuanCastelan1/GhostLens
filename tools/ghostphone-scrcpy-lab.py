#!/usr/bin/env python3
"""A private test viewer. ADB must already reach the explicitly selected QA Android."""
import argparse
import http.server
import json
import re
import secrets
import signal
import socket
import subprocess
import threading
import time

PAGE = """<!doctype html><meta charset=utf-8><title>GhostPhone • H.264 laboratório</title>
<style>body{color:#eee;background:#121412;font:16px system-ui;margin:auto;max-width:550px}canvas{height:80vh;max-width:100%;border:1px solid #bef264;cursor:pointer}p{color:#bef264}</style>
<p id="status">Aguardando vídeo</p><canvas width="720" height="1280" aria-label="Android de laboratório"></canvas>
<script>
const status = document.querySelector('#status'), screen = document.querySelector('canvas');
const ctx = screen.getContext('2d', {willReadFrequently:true});
let configBytes, config, hasKey = false, clicked = null, frames = 0;
const decoder = new VideoDecoder({error(e){status.textContent=e.message}, output(frame){
  ctx.drawImage(frame, 0, 0); frame.close(); frames++;
  if (frames === 1) status.textContent='H.264 conectado · 720 × 1280 · limite 20 FPS';
  if (clicked) {
    const current = ctx.getImageData(0, 0, 720, 1280).data;
    let diff=0, samples=0;
    for(let i=0;i<current.length;i+=172) {
      if(Math.abs(current[i]-clicked.before[i])+Math.abs(current[i+1]-clicked.before[i+1])+Math.abs(current[i+2]-clicked.before[i+2])>60)diff++;
      samples++;
    }
    if(diff/samples>.025){
      const observed=clicked;
      clicked=null;
      requestAnimationFrame(()=>requestAnimationFrame(()=>{
        const ms=Math.round(performance.now()-observed.time);
        status.textContent='Clique até imagem renderizada: '+ms+' ms';
        fetch(location.pathname+'/result',{method:'POST',body:JSON.stringify({ms,frames})});
      }));
    }
  }
}});
screen.onclick = async e => {
  if(!frames) return;
  const rect=screen.getBoundingClientRect();
  const x=Math.floor((e.clientX-rect.left)*720/rect.width), y=Math.floor((e.clientY-rect.top)*1280/rect.height);
  const pending={time:performance.now(),before:ctx.getImageData(0,0,720,1280).data};
  clicked=pending;
  status.textContent='Aguardando mudança…';
  try {
    const r=await fetch(location.pathname+'/tap',{method:'POST',body:JSON.stringify({x,y}),signal:AbortSignal.timeout(8000)});
    if(!r.ok)throw new Error('Comando não executado');
    setTimeout(()=>{
      if(clicked!==pending)return;
      clicked=null;
      status.textContent='Toque recebido. Nenhuma mudança grande na imagem.';
    },1800);
  } catch {
    if(clicked===pending){clicked=null;status.textContent='O Android não confirmou o toque.';}
  }
};
function concat(a,b){const c=new Uint8Array(a.length+b.length);c.set(a);c.set(b,a.length);return c;}
function handle(h,data) {
  const flags=h.getUint8(0);
  if(flags&64){
    for(let i=0;i+7<data.length;i++){
      if(data[i]!==0||data[i+1]!==0)continue;
      const s=data[i+2]===1?i+3:data[i+2]===0&&data[i+3]===1?i+4:0;
      if(!s||(data[s]&31)!==7)continue;
      const codec='avc1.'+Array.from(data.slice(s+1,s+4),x=>x.toString(16).padStart(2,'0')).join('');
      configBytes=data;
      config={codec,codedWidth:720,codedHeight:1280,optimizeForLatency:true};
      decoder.configure(config);
      hasKey=false;
      return;
    }
    return;
  }
  const key=Boolean(flags&32);
  if(!config)return;
  if(decoder.decodeQueueSize>3){decoder.reset();decoder.configure(config);hasKey=false;}
  if(!hasKey&&!key)return;
  hasKey=true;
  const pts=Number(h.getBigUint64(0)&((1n<<61n)-1n));
  decoder.decode(new EncodedVideoChunk({type:key?'key':'delta',timestamp:pts,data:key?concat(configBytes,data):data}));
}
(async()=>{
  const response=await fetch(location.pathname+'/video');
  if(!response.ok)throw new Error('Não foi possível abrir o vídeo');
  let buffer=new Uint8Array(), preamble=true;
  for await(const part of response.body){
    buffer=concat(buffer,part);
    if(preamble){
      if(buffer.length<4) continue;
      if(new DataView(buffer.buffer,buffer.byteOffset,4).getUint32(0)!==0x68323634)throw new Error('Codec diferente de H.264');
      buffer=buffer.subarray(4);
      preamble=false;
    }
    while(buffer.length>=12){
      const header=new DataView(buffer.buffer,buffer.byteOffset,12),size=header.getUint32(8);
      if(header.getUint8(0)&128){
        if(header.getUint32(4)!==720||size!==1280)throw new Error('Resolução do Android diferente de 720 × 1280');
        buffer=buffer.subarray(12);
        continue;
      }
      if(!size||size>8*1024*1024)throw new Error('Quadro H.264 inválido');
      if(buffer.length<12+size)break;
      handle(header,buffer.slice(12,12+size));buffer=buffer.subarray(12+size);
    }
  }
  status.textContent='A transmissão do laboratório terminou.';
})().catch(e=>{status.textContent=e.message});
</script>"""

def launch():
    parser = argparse.ArgumentParser()
    parser.add_argument("--device", required=True)
    parser.add_argument("--server", required=True, help="Official scrcpy server matching --version")
    args = parser.parse_args()
    if not re.fullmatch(r"127\.0\.0\.1:[0-9]+", args.device):
        parser.error("Use a private loopback tunnel to the QA device")

    adb = ["adb", "-s", args.device]
    def adb_call(*a):
        return subprocess.check_output([*adb, *a], text=True, timeout=12).strip()
    if "720x1280" not in adb_call("shell", "wm", "size"):
        raise RuntimeError("O Android QA precisa estar em 720 × 1280")

    scid = f"{secrets.randbelow(0x7fffffff):08x}"
    path = "/data/local/tmp/ghostphone-h264-" + scid + ".jar"
    adb_call("push", args.server, path)
    port = int(adb_call("forward", "tcp:0", "localabstract:scrcpy_" + scid))
    route = "/" + secrets.token_urlsafe(20)
    locked = threading.Lock()

    class Handler(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *args): pass

        def respond(self, status, body=b"", mime="text/plain"):
            self.send_response(status)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if self.path == route:
                return self.respond(200, PAGE.encode(), "text/html; charset=utf-8")
            if self.path != route + "/video":
                return self.respond(404)
            if not locked.acquire(blocking=False):
                return self.respond(409)
            proc = None
            try:
                proc = subprocess.Popen([
                    *adb, "shell", "CLASSPATH=" + path, "app_process", "/", "com.genymobile.scrcpy.Server",
                    "5.0.1", "scid=" + scid, "video=true", "audio=false", "control=false",
                    "tunnel_forward=true", "send_dummy_byte=false", "send_device_meta=false",
                    "send_codec_meta=false", "cleanup=false", "max_fps=20", "video_bit_rate=5000000",
                    "video_codec_options=i-frame-interval=1"
                ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                for _ in range(30):
                    if proc.poll() is not None:
                        break
                    upstream = None
                    try:
                        upstream = socket.create_connection(("127.0.0.1", port), timeout=1)
                        upstream.settimeout(2)
                        first = upstream.recv(65536)
                        if first:
                            break
                        upstream.close()
                    except OSError:
                        if upstream is not None:
                            upstream.close()
                        time.sleep(.15)
                else:
                    return self.respond(503)
                with upstream:
                    self.send_response(200)
                    self.send_header("Content-Type", "application/octet-stream")
                    self.send_header("Transfer-Encoding", "chunked")
                    self.send_header("Cache-Control", "no-store")
                    self.end_headers()
                    def send_chunk(data):
                        self.wfile.write(f"{len(data):X}\r\n".encode() + data + b"\r\n")
                        self.wfile.flush()
                    send_chunk(first)
                    while True:
                        try:
                            chunk = upstream.recv(65536)
                        except socket.timeout:
                            continue
                        if not chunk:
                            send_chunk(b"")
                            return
                        send_chunk(chunk)
            except OSError:
                return
            finally:
                if proc and proc.poll() is None:
                    proc.terminate()
                locked.release()

        def do_POST(self):
            if self.path not in (route + "/tap", route + "/result"):
                return self.respond(404)
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 256:
                return self.respond(400)
            data = json.loads(self.rfile.read(length))
            if self.path.endswith("/result"):
                print("Browser:", data, flush=True)
                return self.respond(200)
            x, y = data.get("x"), data.get("y")
            if type(x) is not int or type(y) is not int or not (0 <= x < 720 and 0 <= y < 1280):
                return self.respond(400)
            before = time.monotonic()
            adb_call("shell", "input", "tap", str(x), str(y))
            print("ADB:", round((time.monotonic()-before)*1000), "ms", flush=True)
            return self.respond(200)

    try:
        signal.signal(signal.SIGTERM, lambda *_: signal.raise_signal(signal.SIGINT))
        with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
            print(f"http://127.0.0.1:{server.server_port}{route}", flush=True)
            server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        adb_call("forward", "--remove", "tcp:" + str(port))
        adb_call("shell", "rm", "-f", path)

if __name__ == "__main__":
    launch()
