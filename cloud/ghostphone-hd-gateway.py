#!/usr/bin/env python3
"""Authenticated 720p browser viewer for managed GhostPhone containers."""
import base64
from collections import deque
from datetime import datetime, timedelta, timezone
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import json
import os
from pathlib import Path
import queue
import re
import secrets
import select
import shlex
import socket
import subprocess
import threading
import time
from urllib.parse import urlencode
from uuid import UUID

spec = importlib.util.spec_from_file_location("worker", Path(__file__).with_name("ghostphone-cloud-worker.py"))
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)

ORIGIN = os.environ["GHOSTPHONE_VIEWER_ORIGIN"].rstrip("/")
SECRET = os.environ["GHOSTPHONE_VIEWER_SECRET"].encode()
if len(SECRET) < 32:
    raise ValueError("Configure uma chave de sessão com pelo menos 32 caracteres")
NODE = os.environ["GHOSTPHONE_NODE_ID"]
ADB = ["adb", "-P", "15068"]
LIVE = {}
USED = {}
TUNNELS = {}
INSTALL_JOBS = {}
TUNNEL_IDLE_TTL = 60.0
LOCK = threading.Lock()
STILL_FRAME_LAB = "4c04e0ee-d773-48b3-b684-7f0eefcaf8ba"


def _consume_ticket_jti(entry):
    with LOCK:
        now = time.time()
        for key in list(USED):
            if USED[key] <= now:
                del USED[key]
        jti = entry.get("jti")
        if not jti or jti in USED:
            return False
        USED[jti] = entry["exp"]
        return True


def _ensure_ghost_privacy_table(pid):
    rules = "\n".join([
        "create table inet ghost_privacy",
        "add chain inet ghost_privacy outgoing { type filter hook output priority -10; policy drop; }",
        "add rule inet ghost_privacy outgoing oifname \"lo\" accept",
        "add rule inet ghost_privacy outgoing oifname \"eth0\" tcp sport 5555 tcp flags & ack == ack accept",
    ])
    subprocess.run(
        ["bash", "-lc",
         f"nsenter -t {pid} -n nft list table inet ghost_privacy >/dev/null 2>&1 || "
         f"(printf '%s\\n' {shlex.quote(rules)} | nsenter -t {pid} -n nft -f -)"],
        check=True, capture_output=True, timeout=8
    )


def _container_net(persona_id):
    name = f"ghostphone-cloud-{UUID(persona_id).hex}"
    running = subprocess.check_output(
        ["docker", "inspect", "--format", "{{.State.Running}}", name],
        text=True, timeout=5
    ).strip()
    if running != "true":
        raise RuntimeError("Android desligado")
    cip = subprocess.check_output(
        ["docker", "inspect", "--format", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}", name],
        text=True, timeout=5
    ).strip()
    gw = subprocess.check_output(
        ["docker", "inspect", "--format", "{{range .NetworkSettings.Networks}}{{.Gateway}}{{end}}", name],
        text=True, timeout=5
    ).strip() or "172.17.0.1"
    return name, cip, gw


def _start_redsocks_nat(persona_id, pid, gw, port):
    redsocks_bin = Path("/usr/sbin/redsocks")
    if not redsocks_bin.exists():
        return None
    phex = UUID(persona_id).hex
    conf_dir = Path("/run/ghostphone-cloud")
    conf_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    conf_path = conf_dir / f"redsocks-{phex}.conf"
    conf_path.write_text(
        "base {\n"
        "  log_debug = off;\n"
        "  log_info = off;\n"
        "  daemon = off;\n"
        "  redirector = iptables;\n"
        "}\n"
        "redsocks {\n"
        "  local_ip = 127.0.0.1;\n"
        "  local_port = 12345;\n"
        f"  ip = {gw};\n"
        f"  port = {port};\n"
        "  type = http-connect;\n"
        "}\n"
        "dnstc {\n"
        "  local_ip = 127.0.0.1;\n"
        "  local_port = 12353;\n"
        "}\n"
    )
    proc = subprocess.Popen(
        ["nsenter", "-t", str(pid), "-n", str(redsocks_bin), "-c", str(conf_path)],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
    )
    time.sleep(0.15)
    if proc.poll() is not None:
        raise RuntimeError("redsocks falhou ao iniciar no container")
    nat_cmd = (
        "modprobe xt_REDIRECT 2>/dev/null || true; "
        f"nsenter -t {pid} -n sh -ec '"
        "iptables -t nat -N GHOSTTUNNEL 2>/dev/null || iptables -t nat -F GHOSTTUNNEL; "
        "iptables -t nat -D OUTPUT -j GHOSTTUNNEL 2>/dev/null || true; "
        f"iptables -t nat -A GHOSTTUNNEL -d {gw}/32 -p tcp --dport {port} -j RETURN; "
        "iptables -t nat -A GHOSTTUNNEL -p udp --dport 53 -j REDIRECT --to-ports 12353; "
        "iptables -t nat -A GHOSTTUNNEL -p tcp --dport 53 -j REDIRECT --to-ports 12345; "
        "iptables -t nat -A GHOSTTUNNEL -d 127.0.0.0/8 -j RETURN; "
        "iptables -t nat -A GHOSTTUNNEL -d 10.0.0.0/8 -j RETURN; "
        "iptables -t nat -A GHOSTTUNNEL -d 172.16.0.0/12 -j RETURN; "
        "iptables -t nat -A GHOSTTUNNEL -d 192.168.0.0/16 -j RETURN; "
        "iptables -t nat -A GHOSTTUNNEL -p tcp -j REDIRECT --to-ports 12345; "
        "iptables -t nat -I OUTPUT 1 -j GHOSTTUNNEL'"
    )
    subprocess.run(["bash", "-lc", nat_cmd], check=True, capture_output=True, timeout=8)
    return proc


def _apply_container_tunnel(persona_id, gw, port):
    name, cip, _ = _container_net(persona_id)
    address = connect(persona_id)
    subprocess.run([*ADB, "-s", address, "shell",
                    f"settings put global http_proxy {gw}:{port}; setprop persist.sys.timezone America/Sao_Paulo; setprop persist.sys.locale pt-BR"],
                   check=True, capture_output=True, timeout=8)
    pid = subprocess.check_output(["docker", "inspect", "--format", "{{.State.Pid}}", name], text=True, timeout=5).strip()
    _ensure_ghost_privacy_table(pid)
    subprocess.run(["bash", "-lc",
                    f"(iptables -C DOCKER-USER -s {cip} -d {gw} -j ACCEPT 2>/dev/null || iptables -I DOCKER-USER 1 -s {cip} -d {gw} -j ACCEPT) && "
                    f"(iptables -C DOCKER-USER -s {cip} ! -d {gw} -j DROP 2>/dev/null || iptables -I DOCKER-USER 2 -s {cip} ! -d {gw} -j DROP) && "
                    f"nsenter -t {pid} -n sh -c 'for h in $(nft -a list chain inet ghost_privacy outgoing | awk \"/ghosttunnel/{{print \\$NF}}\"); do nft delete rule inet ghost_privacy outgoing handle $h; done; "
                    f"H=$(nft -a list chain inet ghost_privacy outgoing | awk \"/policy drop/ {{next}} /drop/ {{print \\$NF; exit}}\"); "
                    f"if [ -n \"$H\" ]; then nft insert rule inet ghost_privacy outgoing position $H ip daddr {gw} tcp dport {port} accept comment \\\"ghosttunnel\\\"; else nft add rule inet ghost_privacy outgoing ip daddr {gw} tcp dport {port} accept comment \\\"ghosttunnel\\\"; fi'"],
                   check=True, capture_output=True, timeout=8)
    return _start_redsocks_nat(persona_id, pid, gw, port)


def _tunnel_reaper_loop():
    while True:
        time.sleep(5)
        now = time.monotonic()
        stale = []
        with LOCK:
            for tid, entry in list(TUNNELS.items()):
                if not entry.get("alive") or (now - entry.get("last_seen", now)) > TUNNEL_IDLE_TTL:
                    stale.append(tid)
        for tid in stale:
            with LOCK:
                _close_tunnel_entry(tid)


def _close_tunnel_entry(tid):
    t = TUNNELS.pop(tid, None)
    if not t:
        return
    t["alive"] = False
    proc = t.get("redsocks_proc")
    if proc:
        try:
            proc.terminate()
            proc.wait(timeout=3)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
    try:
        t["srv"].close()
    except OSError:
        pass
    for sock in list(t["conns"].values()):
        try:
            sock.close()
        except OSError:
            pass
    try:
        name, _, _ = _container_net(t["persona"])
        pid = subprocess.check_output(["docker", "inspect", "--format", "{{.State.Pid}}", name], text=True, timeout=5).strip()
        subprocess.run(["bash", "-lc",
                        f"nsenter -t {pid} -n sh -c '"
                        "iptables -t nat -D OUTPUT -j GHOSTTUNNEL 2>/dev/null || true; "
                        "iptables -t nat -F GHOSTTUNNEL 2>/dev/null || true; "
                        "for h in $(nft -a list chain inet ghost_privacy outgoing 2>/dev/null | awk \"/ghosttunnel/{{print \\$NF}}\"); do nft delete rule inet ghost_privacy outgoing handle $h; done' || true"],
                       capture_output=True, timeout=5)
        address = connect(t["persona"])
        subprocess.run([*ADB, "-s", address, "shell", "settings put global http_proxy :0"],
                       capture_output=True, timeout=5)
    except Exception:
        pass


def _tunnel_accept_loop(tid):
    t = TUNNELS.get(tid)
    if not t:
        return
    srv = t["srv"]
    while t["alive"]:
        try:
            client, _ = srv.accept()
        except OSError:
            break
        cid = secrets.token_hex(6)
        t["conns"][cid] = client
        t["outbox"].put({"op": "open", "cid": cid})

        def _reader(c_sock=client, c_id=cid):
            try:
                while t["alive"]:
                    chunk = c_sock.recv(32768)
                    if not chunk:
                        break
                    t["outbox"].put({"op": "data", "cid": c_id, "b64": base64.b64encode(chunk).decode("ascii")})
            except OSError:
                pass
            finally:
                t["conns"].pop(c_id, None)
                try:
                    c_sock.close()
                except OSError:
                    pass
                t["outbox"].put({"op": "close", "cid": c_id})

        threading.Thread(target=_reader, daemon=True).start()


def decode_ticket(ticket):
    payload, signature = ticket.split(".")
    expected = base64.urlsafe_b64encode(hmac.digest(SECRET, payload.encode(), "sha256")).decode().rstrip("=")
    if not hmac.compare_digest(signature, expected):
        raise ValueError("ticket")
    entry = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    if entry["aud"] != ORIGIN or entry["node"] != NODE or not time.time() < entry["exp"] <= time.time() + 90:
        raise ValueError("ticket expirado")
    entry["persona"] = str(UUID(entry["persona"]))
    entry["sub"] = str(UUID(entry["sub"]))
    return entry


def viewer_lease(entry):
    query = urlencode({"id": "eq." + entry["persona"], "node_id": "eq." + NODE,
                       "user_id": "eq." + entry["sub"], "power": "eq.running"})
    deadline = (datetime.now(timezone.utc) + timedelta(seconds=50)).isoformat()
    # A dedicated, short-lived lease prevents idle shutdown while video is flowing.
    rows = worker.supabase("ghostphone_cloud_personas?" + query, {"viewer_until": deadline},
                           method="PATCH", prefer="return=representation")
    if not rows:
        raise ValueError("persona indisponível")


def connect(persona_id):
    return device({"persona": str(UUID(persona_id))})


def device(entry):
    name = worker.phone_name(entry["persona"])
    instance = worker.inspect(name)
    if not instance or not instance["State"]["Running"]:
        raise ValueError("Android desligado")
    addr = worker.docker("port", name, "5555/tcp")
    if not re.fullmatch(r"127\.0\.0\.1:[0-9]{1,5}", addr):
        raise ValueError("Porta indisponível")
    subprocess.run([*ADB, "connect", addr], check=True, capture_output=True, timeout=7)
    return addr


# DCIM requests have a separate signature and never create a viewer session.
import tempfile
GALLERY_USED = {}
GALLERY_PART = 2097152
GALLERY_PENDING = {}

def assemble_gallery_part(owner, persona, filename, args, content):
    # One anonymous temporary file per device. Only a complete upload reaches Android.
    index,total=args['index'],args['total']
    key=(owner,filename,str(UUID(args['transfer'])),total)
    if not (0 < total <= 67108864 and 0 <= index*GALLERY_PART < total and
            len(content)==min(GALLERY_PART,total-index*GALLERY_PART)):
        raise ValueError("part")
    with LOCK:
        now=time.monotonic()
        for device,entry in list(GALLERY_PENDING.items()):
            if now-entry[2]>300:
                GALLERY_PENDING.pop(device)[1].close()
        if index==0:
            if persona in GALLERY_PENDING:
                GALLERY_PENDING.pop(persona)[1].close()
            if len(GALLERY_PENDING)>=16:
                raise ValueError("busy")
            GALLERY_PENDING[persona]=(key,tempfile.TemporaryFile(),now)
        active,stream,_=GALLERY_PENDING[persona]
        if active!=key or stream.tell()!=index*GALLERY_PART:
            raise ValueError("order")
        stream.write(content)
        if stream.tell()!=total:
            return None
        del GALLERY_PENDING[persona]
        stream.seek(0)
        return stream

GALLERY_TYPES = {"jpg":"image/jpeg","jpeg":"image/jpeg","png":"image/png","webp":"image/webp",
                 "heic":"image/heic","mp4":"video/mp4","mov":"video/quicktime","m4v":"video/mp4","webm":"video/webm"}


def gallery_type(filename):
    if not isinstance(filename, str) or not re.fullmatch(r"[\w -][\w. -]{0,180}\.[a-zA-Z0-9]+",filename):
        return None
    return GALLERY_TYPES.get(filename.rsplit(".",1)[1].lower())


def gallery_request(raw, signature):
    expected = hmac.digest(SECRET,b"gallery-v1."+raw,"sha256").hex()
    if not hmac.compare_digest(signature,expected):
        raise ValueError("signature")
    data=json.loads(raw)
    now=time.time()
    if data["aud"]!=ORIGIN or data["node"]!=NODE or not now<data["exp"]<=now+60:
        raise ValueError("expired")
    with LOCK:
        for nonce in list(GALLERY_USED):
            if GALLERY_USED[nonce]<=now:
                del GALLERY_USED[nonce]
        if data["jti"] in GALLERY_USED:
            raise ValueError("duplicate")
        GALLERY_USED[data["jti"]]=data["exp"]
    persona=str(UUID(data["persona"]))
    query=urlencode({"select":"id","id":"eq."+persona,"node_id":"eq."+NODE,
                     "user_id":"eq."+str(UUID(data["sub"])),"power":"eq.running"})
    if worker.supabase("ghostphone_cloud_personas?"+query,method="GET") != [{"id":persona}]:
        raise ValueError("unavailable")
    container=worker.phone_name(persona)
    def run(*args,content=None):
        return subprocess.run(["docker","exec","-i",container,*args],input=content,
                              capture_output=True,timeout=12,check=True).stdout
    directory="/sdcard/DCIM/Camera"
    op=data["op"]
    args=data["parameters"]
    if op=="/api/phone/dcim":
        run("mkdir","-p",directory)
        names=run("ls","-1t",directory).decode().splitlines()
        return {"code":0,"files":[{"name":n,"is_video":gallery_type(n).startswith("video/")}
                                  for n in names if gallery_type(n)]}
    name=args.get("filename") if op=="/api/phone/upload_media" else args.get("name")
    mime=gallery_type(name)
    if not mime:
        raise ValueError("media")
    path=directory+"/"+name
    if op=="/api/phone/upload_media":
        encoded=args["file_base64"]
        if encoded.startswith("data:"):
            encoded=encoded.split(",",1)[1]
        content=base64.b64decode(encoded,validate=True)
        if not content or len(content)>3100000:
            raise ValueError("size")
        stream=None
        if "transfer" in args:
            stream=assemble_gallery_part(data["sub"],persona,name,args,content)
            if stream is None:
                return {"code":0,"complete":False}
        try:
            run("mkdir","-p",directory)
            command=["sh","-c",'set -C; cat > "$1"',"gallery",path]
            if stream is None:
                run(*command,content=content)
            else:
                subprocess.run(["docker","exec","-i",container,*command],stdin=stream,
                               capture_output=True,timeout=15,check=True)
        finally:
            if stream is not None:
                stream.close()
    else:
        run("sh","-c",'test -f "$1" && test ! -L "$1"',"gallery",path)
        if op=="/api/phone/dcim_file":
            size=int(run("stat","-c","%s",path))
            if "part" in args:
                part=int(args["part"])
                if not 0<=part*GALLERY_PART<size<=67108864:
                    raise ValueError("size")
                chunk=run("dd","if="+path,"bs="+str(GALLERY_PART),"skip="+str(part),"count=1")
                return {"code":0,"mime":mime,"size":size,"chunk":base64.b64encode(chunk).decode()}
            if size>3100000:
                raise ValueError("size")
            encoded=base64.b64encode(run("cat",path)).decode()
            return {"code":0,"data_url":"data:"+mime+";base64,"+encoded}
        if op!="/api/phone/dcim_delete":
            raise ValueError("operation")
        run("rm",path)
    run("am","broadcast","-a","android.intent.action.MEDIA_SCANNER_SCAN_FILE","-d","file://"+path)
    return {"code":0,"complete":True}



# --- GhostAgent tasks (Pilot): one running task per persona, queued in-node.
AGENT_TASKS = {}
AGENT_LOCKS = {}
AGENT_KINDS = {"warmup_day", "engagement_likes", "engagement_interest",
               "account_status", "certificate", "comments_reply"}


def _agent_run(task_id, entry):
    lock = AGENT_LOCKS.setdefault(entry["persona"], threading.Lock())
    with lock:
        task = AGENT_TASKS.get(task_id)
        if not task:
            return
        task["status"] = "running"
        stop_lease = threading.Event()

        def renew():
            while not stop_lease.wait(30):
                try:
                    viewer_lease(entry)
                except Exception:
                    return

        threading.Thread(target=renew, daemon=True).start()
        try:
            address = device(entry)
            script = Path(__file__).with_name("ghostagent-task.py")
            state_dir = os.environ.get("GHOSTAGENT_TASK_STATE", "/tmp/ghostagent-tasks")
            proc = subprocess.run(
                ["python3", str(script), "--confirm", "--device", address,
                 "--adb-port", "15068", "--state-dir", state_dir],
                input=json.dumps(task["payload"]), capture_output=True, text=True,
                timeout=1900)
            result = json.loads(proc.stdout.strip().splitlines()[-1])
            task["result"] = result
            task["status"] = result.get("outcome") or "failed"
            if task["status"] == "dry_run":
                task["status"] = "failed"
        except Exception:
            task["status"] = "failed"
            task["result"] = {"outcome": "failed", "completed": False,
                              "note": "Executor do agente falhou no nó. Confira a conta antes de repetir."}
        finally:
            stop_lease.set()
            task.pop("payload", None)


def agent_task(entry, data):
    payload = data.get("task") or {}
    task_id = str(payload.get("task_id") or "")
    if payload.get("kind") not in AGENT_KINDS or payload.get("confirm") is not True:
        raise ValueError("tarefa do agente recusada")
    if not re.fullmatch(r"[A-Za-z0-9_-]{8,80}", task_id):
        raise ValueError("task_id inválido")
    viewer_lease(entry)
    with LOCK:
        existing = AGENT_TASKS.get(task_id)
        if existing and existing["persona"] == entry["persona"]:
            return {"task_id": task_id, "status": existing["status"]}
        AGENT_TASKS[task_id] = {"persona": entry["persona"], "status": "queued",
                                "result": None, "payload": payload}
        # Bound memory: drop oldest finished tasks beyond 50.
        finished = [k for k, v in AGENT_TASKS.items()
                    if v["status"] not in ("queued", "running")]
        for key in finished[:-50]:
            AGENT_TASKS.pop(key, None)
    threading.Thread(target=_agent_run, args=(task_id, entry), daemon=True).start()
    return {"task_id": task_id, "status": "queued"}


def agent_task_status(entry, data):
    task_id = str(data.get("task_id") or "")
    with LOCK:
        task = AGENT_TASKS.get(task_id)
        if not task or task["persona"] != entry["persona"]:
            return None
        return {"task_id": task_id, "status": task["status"], "result": task["result"]}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, format, *args):
        # No cookies, tickets or request URLs in gateway logs.
        return

    def respond(self, code, data=None):
        payload = json.dumps(data or {}).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(payload)

    def session(self):
        header = self.headers.get("Authorization", "")
        with LOCK:
            entry = LIVE.get(header.removeprefix("Bearer ")) if header.startswith("Bearer ") else None
            if not entry or entry["until"] < time.monotonic():
                raise ValueError("Sessão expirada")
            return entry

    def body(self):
        length = int(self.headers.get("Content-Length", "0"))
        limit = 2097152 if self.path == "/tunnel_push" else (16384 if self.path in ("/agent_task", "/agent_task_status") else 4096)
        if not 0 < length <= limit:
            raise ValueError("Requisição inválida")
        data = json.loads(self.rfile.read(length))
        if not isinstance(data, dict):
            raise ValueError("Requisição inválida")
        return data

    def _tunnel_auth(self, tid):
        t = TUNNELS.get(tid)
        if not t or not t["alive"]:
            return None, (404, {"error": "tunnel_closed"})
        auth = self.headers.get("X-Tunnel-Auth") or ""
        if not auth or not hmac.compare_digest(auth, t["secret"]):
            return None, (401, {"error": "unauthorized_tunnel"})
        return t, None

    def do_POST(self):
        server_paths = ("/agent_task", "/agent_task_status", "/apps_catalog",
                        "/sync_apks", "/install_app", "/install_app_status", "/tunnel_status")
        tunnel_paths = ("/tunnel_register", "/tunnel_pull", "/tunnel_push", "/tunnel_close")
        origin = self.headers.get("Origin")
        if origin != ORIGIN and not (origin is None and self.path in (*server_paths, *tunnel_paths)):
            return self.respond(403)
        try:
            if self.path == "/gallery":
                size=int(self.headers.get("Content-Length","0"))
                if not 0<size<=4500000:
                    return self.respond(413)
                return self.respond(200,gallery_request(self.rfile.read(size),self.headers.get("X-Gallery-Signature","")))
            data = self.body()
            if self.path == "/session":
                entry = decode_ticket(data.get("ticket", ""))
                with LOCK:
                    now = time.time()
                    for key in list(USED):
                        if USED[key] <= now:
                            del USED[key]
                    if entry["jti"] in USED:
                        return self.respond(409)
                    USED[entry["jti"]] = entry["exp"]
                viewer_lease(entry)
                entry.update(until=time.monotonic() + 900, streaming=False, inputs=deque(), address=device(entry))
                session = secrets.token_urlsafe(32)
                with LOCK:
                    for key in list(LIVE):
                        if LIVE[key]["until"] <= time.monotonic():
                            del LIVE[key]
                    if any(other["persona"] == entry["persona"] and other["streaming"] for other in LIVE.values()):
                        return self.respond(409)
                    LIVE[session] = entry
                subprocess.Popen([*ADB, "-s", entry["address"], "shell",
                                  "setprop persist.sys.timezone America/Sao_Paulo; settings put global auto_time_zone 0; settings put system screen_off_timeout 2147483647; svc power stayon true; input keyevent 224; wm dismiss-keyguard"],
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                return self.respond(200, {"session": session, "still_frames": entry["persona"] == STILL_FRAME_LAB})
            if self.path == "/tunnel_register":
                ticket = decode_ticket(data["ticket"])
                if ticket.get("purpose") not in (None, "tunnel"):
                    return self.respond(403, {"error": "invalid_ticket_purpose"})
                if not _consume_ticket_jti(ticket):
                    return self.respond(409, {"error": "ticket_already_used"})
                persona_id = ticket["persona"]
                with LOCK:
                    for old_id in [k for k, v in TUNNELS.items() if v["persona"] == persona_id]:
                        _close_tunnel_entry(old_id)
                _, _, gw = _container_net(persona_id)
                srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
                srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                srv.bind((gw, 0))
                srv.listen(64)
                port = srv.getsockname()[1]
                try:
                    redsocks_proc = _apply_container_tunnel(persona_id, gw, port)
                except Exception as exc:
                    try:
                        srv.close()
                    except OSError:
                        pass
                    return self.respond(503, {"error": f"tunnel_apply_failed: {exc}"})
                tid = secrets.token_urlsafe(24)
                t_secret = secrets.token_urlsafe(32)
                TUNNELS[tid] = {
                    "persona": persona_id, "sub": ticket.get("sub"), "secret": t_secret,
                    "port": port, "gw": gw, "srv": srv, "redsocks_proc": redsocks_proc,
                    "conns": {}, "outbox": queue.Queue(), "alive": True, "last_seen": time.monotonic()
                }
                threading.Thread(target=_tunnel_accept_loop, args=(tid,), daemon=True).start()
                return self.respond(200, {
                    "tunnel_id": tid, "tunnel_secret": t_secret, "port": port, "gw": gw,
                    "persona": persona_id, "ttl_seconds": TUNNEL_IDLE_TTL
                })
            if self.path == "/tunnel_status":
                ticket = decode_ticket(data["ticket"])
                if ticket.get("purpose") != "tunnel_status":
                    return self.respond(403, {"error": "invalid_ticket_purpose"})
                persona_id = ticket["persona"]
                sub = ticket.get("sub")
                with LOCK:
                    match = next(
                        (v for v in TUNNELS.values()
                         if v["alive"] and v["persona"] == persona_id and v.get("sub") == sub),
                        None
                    )
                if not match:
                    return self.respond(200, {"tunnel_connected": False, "last_seen_age_s": None})
                return self.respond(200, {
                    "tunnel_connected": True,
                    "last_seen_age_s": round(max(0.0, time.monotonic() - match["last_seen"]), 1)
                })
            if self.path == "/tunnel_pull":
                t, err = self._tunnel_auth(data.get("tunnel_id"))
                if err:
                    return self.respond(*err)
                t["last_seen"] = time.monotonic()
                events = []
                try:
                    events.append(t["outbox"].get(timeout=15))
                    while len(events) < 32 and not t["outbox"].empty():
                        events.append(t["outbox"].get_nowait())
                except queue.Empty:
                    pass
                return self.respond(200, {"events": events})
            if self.path == "/tunnel_push":
                t, err = self._tunnel_auth(data.get("tunnel_id"))
                if err:
                    return self.respond(*err)
                t["last_seen"] = time.monotonic()
                for ev in (data.get("events") or []):
                    cid = ev.get("cid")
                    sock = t["conns"].get(cid)
                    if not sock:
                        continue
                    if ev.get("op") == "data":
                        try:
                            sock.sendall(base64.b64decode(ev.get("b64") or ""))
                        except OSError:
                            t["conns"].pop(cid, None)
                            try:
                                sock.close()
                            except OSError:
                                pass
                    elif ev.get("op") == "close":
                        t["conns"].pop(cid, None)
                        try:
                            sock.close()
                        except OSError:
                            pass
                return self.respond(200, {"ok": True})
            if self.path == "/tunnel_close":
                _, err = self._tunnel_auth(data.get("tunnel_id"))
                if err:
                    return self.respond(*err)
                with LOCK:
                    _close_tunnel_entry(data.get("tunnel_id"))
                return self.respond(200, {"ok": True})
            if self.path == "/apps_catalog":
                decode_ticket(data["ticket"])
                manifest_path = Path("/opt/ghostlens/apks/manifest.json")
                manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {"apps": {}}
                return self.respond(200, manifest)
            if self.path == "/sync_apks":
                decode_ticket(data["ticket"])
                return self.respond(410, {
                    "error": "disabled",
                    "message": "Sincronização por persona de referência desativada. Use a GhostLens Store.",
                })
            if self.path == "/install_app":
                ticket = decode_ticket(data["ticket"])
                app_key = data.get("app")
                if app_key not in ("instagram", "tiktok"):
                    return self.respond(400, {"error": "App inválido"})
                current_dir = Path(f"/opt/ghostlens/apks/{app_key}/current")
                apks = sorted(current_dir.glob("*.apk")) if current_dir.exists() else []
                if not apks:
                    apks = sorted(Path(f"/opt/ghostlens/apks/{app_key}").glob("*.apk"))
                if not apks:
                    return self.respond(404, {"error": f"{app_key} ainda não disponível nos servidores da GhostLens Store."})
                try:
                    address = connect(ticket["persona"])
                except Exception:
                    return self.respond(409, {
                        "error": "persona_stopped",
                        "message": "Ligue o Android desta persona primeiro antes de instalar o app."
                    })
                job_id = secrets.token_urlsafe(16)
                with LOCK:
                    INSTALL_JOBS[job_id] = {
                        "status": "installing", "app": app_key,
                        "persona": ticket["persona"], "sub": ticket.get("sub"),
                        "files": len(apks), "error": "", "ts": time.monotonic()
                    }

                def _run_install(jid=job_id, addr=address, files=apks):
                    try:
                        cmd = [*ADB, "-s", addr, "install-multiple" if len(files) > 1 else "install", "-r", *map(str, files)]
                        res = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
                        with LOCK:
                            if res.returncode != 0:
                                INSTALL_JOBS[jid]["status"] = "error"
                                INSTALL_JOBS[jid]["error"] = (res.stderr or res.stdout or "Falha ao instalar APK")[:240]
                            else:
                                INSTALL_JOBS[jid]["status"] = "done"
                    except Exception as exc:
                        with LOCK:
                            INSTALL_JOBS[jid]["status"] = "error"
                            INSTALL_JOBS[jid]["error"] = str(exc)[:240]

                threading.Thread(target=_run_install, daemon=True).start()
                return self.respond(202, {
                    "ok": True, "status": "installing", "job_id": job_id,
                    "app": app_key, "persona": ticket["persona"], "files": len(apks)
                })
            if self.path == "/install_app_status":
                ticket = decode_ticket(data["ticket"])
                job_id = data.get("job_id")
                with LOCK:
                    job = INSTALL_JOBS.get(job_id)
                    if not job or job["persona"] != ticket["persona"] or job.get("sub") != ticket.get("sub"):
                        return self.respond(404, {"error": "job_not_found"})
                    return self.respond(200, {
                        "ok": job["status"] != "error",
                        "status": job["status"],
                        "app": job["app"],
                        "files": job["files"],
                        "error": job["error"] or None
                    })
            if self.path == "/agent_task":
                entry = decode_ticket(data["ticket"])
                return self.respond(202, agent_task(entry, data))
            if self.path == "/agent_task_status":
                entry = decode_ticket(data["ticket"])
                result = agent_task_status(entry, data)
                if result is None:
                    return self.respond(404, {"error": "task_not_found"})
                return self.respond(200, result)
            if self.path == "/mobile_ticket":
                entry = self.session()
                payload = base64.urlsafe_b64encode(json.dumps({
                    "aud": ORIGIN, "node": NODE, "sub": entry["sub"], "persona": entry["persona"],
                    "jti": secrets.token_urlsafe(12), "exp": int(time.time()) + 60
                }).encode()).decode().rstrip("=")
                sig = base64.urlsafe_b64encode(hmac.digest(SECRET, payload.encode(), "sha256")).decode().rstrip("=")
                return self.respond(200, {"url": f"{ORIGIN}/#ticket={payload}.{sig}"})
            if self.path == "/input":
                entry = self.session()
                if not entry["streaming"] and entry.get("frame_until", 0) < time.monotonic():
                    return self.respond(409)
                if data.get("action") == "unlock":
                    subprocess.run([*ADB, "-s", entry["address"], "shell",
                                    "input keyevent 224 && wm dismiss-keyguard"],
                                   check=True, capture_output=True, timeout=5)
                    return self.respond(200, {"ok": True})
                command = self.input_args(data)
                with LOCK:
                    now = time.monotonic()
                    inputs = entry["inputs"]
                    while inputs and inputs[0] <= now - 1:
                        inputs.popleft()
                    if len(inputs) >= 8:
                        return self.respond(429)
                    inputs.append(now)
                subprocess.run([*ADB, "-s", entry["address"], "shell", shlex.join(["input", *command])],
                               check=True, capture_output=True, timeout=4)
                return self.respond(200, {"ok": True})
            return self.respond(404)
        except (AttributeError, KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError):
            return self.respond(403)

    @staticmethod
    def input_args(data):
        action = data.get("action")
        keycodes = {"back": "4", "home": "3", "power": "26", "volume_up": "24", "volume_down": "25", "wake": "224"}
        if action == "unlock":
            return ["keyevent", "224"]
        if action in keycodes:
            return ["keyevent", keycodes[action]]
        if action == "text":
            text = data.get("text")
            if not isinstance(text, str) or not re.fullmatch(r"[ -~]{1,160}", text):
                raise ValueError("Texto inválido")
            return ["text", text.replace(" ", "%s")]
        if action not in ("tap", "swipe"):
            raise ValueError("Ação inválida")
        fields = ["x", "y"] if action == "tap" else ["x", "y", "toX", "toY"]
        points = [data.get(key) for key in fields]
        if any(type(value) is not int or not 0 <= value < limit
               for value, limit in zip(points, (720, 1280, 720, 1280))):
            raise ValueError("Coordenada inválida")
        return [action, *map(str, points), *(["320"] if action == "swipe" else [])]

    def do_GET(self):
        if self.path == "/":
            html = Path(__file__).with_name("ghostphone-managed-hd.html").read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(html)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("X-Frame-Options", "DENY")
            self.send_header("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src blob:; media-src blob:; frame-ancestors 'none'")
            self.end_headers()
            self.wfile.write(html)
        elif self.path == "/frame":
            return self.frame()
        elif self.path == "/video":
            try:
                entry = self.session()
            except ValueError:
                return self.respond(401)
            with LOCK:
                if any(other["persona"] == entry["persona"] and other["streaming"] for other in LIVE.values()):
                    return self.respond(409)
                entry["streaming"] = True
            try:
                return self.video(entry)
            finally:
                with LOCK:
                    entry["streaming"] = False
        else:
            return self.respond(404)

    def frame(self):
        try:
            entry = self.session()
        except ValueError:
            return self.respond(401)
        if entry["persona"] != STILL_FRAME_LAB:
            return self.respond(404)
        with LOCK:
            now = time.monotonic()
            if now - entry.get("frame_requested_at", 0) < 0.8:
                return self.respond(429)
            entry["frame_requested_at"] = now
        try:
            if now >= entry.get("frame_renew_at", 0):
                viewer_lease(entry)
                entry["frame_renew_at"] = now + 15
            png = subprocess.check_output(
                [*ADB, "-s", entry["address"], "exec-out", "screencap", "-p"], timeout=5
            )
            if not png.startswith(b"\x89PNG\r\n\x1a\n"):
                return self.respond(503)
        except (OSError, ValueError, subprocess.SubprocessError):
            return self.respond(503)
        entry["frame_until"] = time.monotonic() + 10
        self.send_response(200)
        self.send_header("Content-Type", "image/png")
        self.send_header("Content-Length", str(len(png)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(png)
        except OSError:
            pass

    def video(self, entry):
        # Remux Android's original H.264. No transcoding and no extra GPU requirement.
        encoder = subprocess.Popen([*ADB, "-s", entry["address"], "exec-out", "screenrecord",
                                    "--size", "720x1280", "--bit-rate", "5000000",
                                    "--time-limit", "165", "--output-format=h264", "-"],
                                   stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        try:
            muxer = subprocess.Popen(["ffmpeg", "-loglevel", "error", "-fflags", "+genpts",
                                      "-r", "30", "-probesize", "32768", "-analyzeduration", "0", "-f", "h264", "-i", "pipe:0", "-an", "-c:v", "copy",
                                      "-movflags", "+empty_moov+default_base_moof+frag_keyframe",
                                      "-frag_duration", "150000", "-f", "mp4", "pipe:1"],
                                     stdin=encoder.stdout, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
            encoder.stdout.close()
            self.send_response(200)
            self.send_header("Content-Type", "video/mp4")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Accel-Buffering", "no")
            self.end_headers()
            self.connection.settimeout(10)
            renew_at = 0
            try:
                while time.monotonic() < entry["until"]:
                    ready = select.select([muxer.stdout], [], [], 15)[0]
                    if time.monotonic() >= renew_at:
                        viewer_lease(entry)
                        renew_at = time.monotonic() + 15
                    if not ready:
                        # Screen is static; keep lease alive until screenrecord emits new frames or hits time-limit.
                        if encoder.poll() is not None or muxer.poll() is not None:
                            break
                        continue
                    frame = muxer.stdout.read1(32768)
                    if not frame:
                        break
                    self.wfile.write(frame)
                    self.wfile.flush()
            except (OSError, ValueError):
                pass
            finally:
                muxer.kill()
                muxer.wait(timeout=4)
        finally:
            encoder.kill()
            encoder.wait(timeout=4)


if __name__ == "__main__":
    subprocess.run([*ADB, "start-server"], check=True, timeout=10)
    threading.Thread(target=_tunnel_reaper_loop, daemon=True).start()
    ThreadingHTTPServer(("127.0.0.1", 9097), Handler).serve_forever()
