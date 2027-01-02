#!/usr/bin/env python3
"""GhostTunnel 4G/5G Local Daemon — Multi-persona, zero-CLI-token client.

Runs locally on 127.0.0.1:47820 and pairs with https://www.ghostlens.cloud/tunnel.html
so subscribers can connect/disconnect multiple Cloud Androids (Starter 1, Pro 2, Enterprise 5)
without using a terminal or passing tokens on the command line.
"""
import argparse
import base64
import http.client
import http.server
import json
import os
import queue
import re
import select
import socket
import socketserver
import ssl
import subprocess
import threading
import time
from urllib.parse import parse_qs, urlparse
from uuid import UUID

MOBILE_KEYWORDS = (
    "vivo", "claro", "tim", "telefonica", "telefônica", "oi ", "algar",
    "brisanet", "mobile", "cellular", "lte", "4g", "5g", "t-mobile", "verizon", "at&t"
)
ALLOWED_ORIGINS = {
    "https://www.ghostlens.cloud",
    "https://ghostlens.cloud",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
}

SESSIONS_LOCK = threading.Lock()
SESSIONS = {}  # persona_id -> session dict
NET_CACHE = {"ts": 0.0, "ip": "", "ip_masked": "", "isp": "", "city": "", "is_mobile": False, "error": ""}


def mask_ip(ip):
    if not ip:
        return ""
    if ":" in ip:
        parts = ip.split(":")
        return f"{parts[0]}:***:{parts[-1]}" if len(parts) >= 2 else "***"
    parts = ip.split(".")
    return f"{parts[0]}.***.***.{parts[-1]}" if len(parts) == 4 else "***"


_HTTP_LOCAL = threading.local()
_SSL_CONTEXT = None


def _build_ssl_context():
    global _SSL_CONTEXT
    if _SSL_CONTEXT is not None:
        return _SSL_CONTEXT
    try:
        import certifi
        _SSL_CONTEXT = ssl.create_default_context(cafile=certifi.where())
        return _SSL_CONTEXT
    except Exception:
        pass
    for ca_path in (
        "/etc/ssl/cert.pem",
        "/etc/ssl/certs/ca-certificates.crt",
        "/opt/homebrew/etc/openssl@3/cert.pem",
        "/usr/local/etc/openssl@3/cert.pem",
    ):
        if os.path.exists(ca_path):
            _SSL_CONTEXT = ssl.create_default_context(cafile=ca_path)
            return _SSL_CONTEXT
    # macOS python.org installs often lack bundled CAs: export trusted OS root CAs safely.
    mac_ca = os.path.expanduser("~/.ghosttunnel_ca.pem")
    if os.name == "posix" and os.path.exists("/usr/bin/security"):
        try:
            pem = subprocess.check_output(
                ["/usr/bin/security", "find-certificate", "-a", "-p",
                 "/System/Library/Keychains/SystemRootCertificates.keychain"],
                timeout=10,
            )
            if pem.strip():
                with open(mac_ca, "wb") as f:
                    f.write(pem)
                _SSL_CONTEXT = ssl.create_default_context(cafile=mac_ca)
                return _SSL_CONTEXT
        except Exception:
            pass
    _SSL_CONTEXT = ssl.create_default_context()
    return _SSL_CONTEXT


def _get_conn(parsed, timeout):
    pool = getattr(_HTTP_LOCAL, "conns", None)
    if pool is None:
        pool = {}
        _HTTP_LOCAL.conns = pool
    key = (parsed.scheme, parsed.netloc)
    conn = pool.get(key)
    if conn is not None:
        if conn.sock is not None:
            conn.sock.settimeout(timeout)
            return conn
        pool.pop(key, None)
    if parsed.scheme == "https":
        conn = http.client.HTTPSConnection(parsed.netloc, timeout=timeout, context=_build_ssl_context())
    else:
        conn = http.client.HTTPConnection(parsed.netloc, timeout=timeout)
    pool[key] = conn
    return conn


def curl_json(url, method="GET", headers=None, payload=None, timeout=25):
    parsed = urlparse(url)
    path = parsed.path or "/"
    if parsed.query:
        path = f"{path}?{parsed.query}"
    body = json.dumps(payload).encode("utf-8") if payload is not None else None
    req_headers = {"Connection": "keep-alive", **(headers or {})}
    if body is not None:
        req_headers.setdefault("Content-Type", "application/json")
        req_headers["Content-Length"] = str(len(body))
    for attempt in range(2):
        conn = _get_conn(parsed, timeout)
        try:
            conn.request(method, path, body=body, headers=req_headers)
            resp = conn.getresponse()
            raw = resp.read()
            if resp.status >= 400:
                raise RuntimeError(f"HTTP {resp.status}: {raw.decode('utf-8', 'replace')[:180]}")
            return json.loads(raw.decode("utf-8"))
        except (http.client.HTTPException, OSError):
            pool = getattr(_HTTP_LOCAL, "conns", {})
            pool.pop((parsed.scheme, parsed.netloc), None)
            try:
                conn.close()
            except Exception:
                pass
            if attempt == 1:
                raise


def check_pc_mobile_network(force=False):
    now = time.monotonic()
    if not force and (now - NET_CACHE["ts"]) < 10.0 and not NET_CACHE["error"]:
        return dict(NET_CACHE)
    try:
        data = curl_json("https://ipwho.is/", timeout=8)
        conn = data.get("connection") or {}
        isp = str(conn.get("isp") or conn.get("org") or "")
        isp_low = f"{isp} {conn.get('org', '')}".lower()
        ip = str(data.get("ip") or "")
        res = {
            "ts": now,
            "ip": ip,
            "ip_masked": mask_ip(ip),
            "isp": isp,
            "city": str(data.get("city") or ""),
            "is_mobile": any(k in isp_low for k in MOBILE_KEYWORDS),
            "error": "",
        }
    except Exception as exc:
        res = {
            "ts": now,
            "ip": "",
            "ip_masked": "",
            "isp": "",
            "city": "",
            "is_mobile": False,
            "error": f"Falha ao verificar rede local: {exc}",
        }
    NET_CACHE.update(res)
    return res


class LocalRelayProxy(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):
        return

    def do_CONNECT(self):
        host, _, port_str = self.path.partition(":")
        try:
            remote = socket.create_connection((host, int(port_str or 443)), timeout=15)
        except OSError as exc:
            self.send_error(502, str(exc))
            return
        self.send_response(200, "Connection Established")
        self.end_headers()
        self._relay(self.connection, remote)

    def do_GET(self):
        self._forward()

    def do_POST(self):
        self._forward()

    def _forward(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length > 0 else None
        cmd = ["curl", "-sS", "-i", "--max-time", "25", "-X", self.command]
        if body:
            cmd += ["--data-binary", body.decode("latin1")]
        cmd.append(self.path)
        try:
            raw = subprocess.check_output(cmd)
            self.connection.sendall(raw)
        except Exception as exc:
            self.send_error(502, str(exc))

    @staticmethod
    def _relay(a, b):
        try:
            while True:
                r, _, _ = select.select([a, b], [], [], 60)
                if not r:
                    break
                for s in r:
                    d = s.recv(65536)
                    if not d:
                        return
                    (b if s is a else a).sendall(d)
        except OSError:
            pass
        finally:
            try:
                b.close()
            except OSError:
                pass


class ThreadedProxy(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True


def _public_session_view(sess):
    return {
        "persona": sess["persona"],
        "persona_name": sess.get("persona_name") or "",
        "account_id": sess.get("account_id") or "",
        "state": sess["state"],
        "ok": sess["ok"],
        "mobile_4g": sess["mobile_4g"],
        "tunnel_connected": sess["tunnel_connected"],
        "android_verified": sess["android_verified"],
        "needs_reconnect": bool(sess.get("needs_reconnect", False)),
        "isp": sess["isp"],
        "ip_masked": sess["ip_masked"],
        "city": sess["city"],
        "error": sess["error"],
        "updated_at": sess["updated_at"],
    }


def _stop_session_locked(persona_id, reason="", reconnect=False):
    sess = SESSIONS.get(persona_id)
    if not sess:
        return
    sess["stop_event"].set()
    sess["tunnel_connected"] = False
    sess["android_verified"] = False
    sess["ok"] = False
    sess["needs_reconnect"] = bool(reconnect)
    if reason:
        sess["state"] = "disconnected"
        sess["error"] = reason
    sess["updated_at"] = time.time()
    for sock in list(sess.get("local_conns", {}).values()):
        try:
            sock.close()
        except OSError:
            pass
    sess["local_conns"].clear()
    tid = sess.get("tunnel_id")
    t_secret = sess.get("tunnel_secret")
    gw = sess.get("gw")
    sess["tunnel_id"] = ""
    sess["tunnel_secret"] = ""
    if tid and t_secret and gw:
        def _notify_close():
            try:
                curl_json(
                    f"{gw}/tunnel_close", "POST",
                    headers={"Content-Type": "application/json", "X-Tunnel-Auth": t_secret},
                    payload={"tunnel_id": tid}, timeout=5,
                )
            except Exception:
                pass
        threading.Thread(target=_notify_close, daemon=True).start()


def _start_persona_session(persona_id, persona_name, gw, ticket, account_id, local_port):
    net = check_pc_mobile_network(force=True)
    if not net["is_mobile"]:
        err = net["error"] or f"Rede fixa/Wi-Fi detectada ({net['isp'] or 'desconhecida'}). Conecte no 4G/5G."
        with SESSIONS_LOCK:
            _stop_session_locked(persona_id, err)
            SESSIONS[persona_id] = {
                "persona": persona_id, "persona_name": persona_name, "account_id": account_id,
                "state": "error", "ok": False, "mobile_4g": False,
                "tunnel_connected": False, "android_verified": False,
                "isp": net["isp"], "ip_masked": net["ip_masked"], "city": net["city"],
                "error": err, "updated_at": time.time(),
                "stop_event": threading.Event(), "local_conns": {},
            }
        return _public_session_view(SESSIONS[persona_id])

    gw = gw.rstrip("/")
    reg = curl_json(
        f"{gw}/tunnel_register", "POST",
        headers={"Content-Type": "application/json"},
        payload={"ticket": ticket}, timeout=20,
    )
    tid = reg["tunnel_id"]
    t_secret = reg["tunnel_secret"]

    stop_event = threading.Event()
    push_q = queue.Queue()
    local_conns = {}

    with SESSIONS_LOCK:
        _stop_session_locked(persona_id)
        sess = {
            "persona": persona_id,
            "persona_name": persona_name,
            "account_id": account_id,
            "gw": gw,
            "tunnel_id": tid,
            "tunnel_secret": t_secret,
            "state": "connected",
            "ok": True,
            "mobile_4g": True,
            "tunnel_connected": True,
            "android_verified": True,
            "needs_reconnect": False,
            "isp": net["isp"],
            "ip_masked": net["ip_masked"],
            "city": net["city"],
            "error": "",
            "updated_at": time.time(),
            "stop_event": stop_event,
            "local_conns": local_conns,
        }
        SESSIONS[persona_id] = sess

    def pusher():
        fails = 0
        while not stop_event.is_set():
            batch = []
            try:
                batch.append(push_q.get(timeout=0.01))
                while len(batch) < 32 and not push_q.empty():
                    batch.append(push_q.get_nowait())
            except queue.Empty:
                continue
            sent = False
            for _ in range(4):
                if stop_event.is_set():
                    break
                try:
                    curl_json(
                        f"{gw}/tunnel_push", "POST",
                        headers={"Content-Type": "application/json", "X-Tunnel-Auth": t_secret},
                        payload={"tunnel_id": tid, "events": batch}, timeout=15,
                    )
                    sent = True
                    fails = 0
                    break
                except Exception as exc:
                    last_exc = exc
                    time.sleep(0.8)
            if not sent and not stop_event.is_set():
                fails += 1
                if fails >= 3:
                    with SESSIONS_LOCK:
                        _stop_session_locked(persona_id, f"Falha ao enviar dados pelo túnel: {last_exc}", reconnect=True)
                    break

    def puller():
        fails = 0
        while not stop_event.is_set():
            try:
                res = curl_json(
                    f"{gw}/tunnel_pull", "POST",
                    headers={"Content-Type": "application/json", "X-Tunnel-Auth": t_secret},
                    payload={"tunnel_id": tid}, timeout=25,
                )
                fails = 0
            except Exception as exc:
                fails += 1
                if fails >= 5:
                    with SESSIONS_LOCK:
                        _stop_session_locked(persona_id, f"Conexão perdida com o gateway: {exc}", reconnect=True)
                    break
                time.sleep(1.0)
                continue
            with SESSIONS_LOCK:
                if sess.get("tunnel_id") == tid:
                    sess["updated_at"] = time.time()
            for ev in res.get("events", []):
                cid, op = ev.get("cid"), ev.get("op")
                if op == "open":
                    try:
                        s = socket.create_connection(("127.0.0.1", local_port), timeout=10)
                    except OSError:
                        push_q.put({"op": "close", "cid": cid})
                        continue
                    local_conns[cid] = s

                    def _pump(sock=s, c_id=cid):
                        try:
                            while not stop_event.is_set():
                                chunk = sock.recv(32768)
                                if not chunk:
                                    break
                                push_q.put({"op": "data", "cid": c_id, "b64": base64.b64encode(chunk).decode("ascii")})
                        except OSError:
                            pass
                        finally:
                            local_conns.pop(c_id, None)
                            try:
                                sock.close()
                            except OSError:
                                pass
                            push_q.put({"op": "close", "cid": c_id})

                    threading.Thread(target=_pump, daemon=True).start()
                elif op == "data" and cid in local_conns:
                    try:
                        local_conns[cid].sendall(base64.b64decode(ev.get("b64") or ""))
                    except OSError:
                        local_conns.pop(cid, None)
                elif op == "close" and cid in local_conns:
                    try:
                        local_conns.pop(cid).close()
                    except OSError:
                        pass

    threading.Thread(target=pusher, daemon=True).start()
    threading.Thread(target=puller, daemon=True).start()
    print(f"[GhostTunnel] Conectado: {net['isp']} ({net['ip_masked']}) -> {persona_name or persona_id} (porta {reg['port']})", flush=True)
    return _public_session_view(sess)


def make_handler(local_port):
    class LocalApiHandler(http.server.BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            return

        def _cors_origin(self):
            origin = self.headers.get("Origin")
            return origin if origin in ALLOWED_ORIGINS else None

        def _send_json(self, status, payload):
            body = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            cors = self._cors_origin()
            if cors:
                self.send_header("Access-Control-Allow-Origin", cors)
                self.send_header("Vary", "Origin")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_OPTIONS(self):
            cors = self._cors_origin()
            if not cors:
                self.send_response(403)
                self.end_headers()
                return
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", cors)
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Vary", "Origin")
            self.end_headers()

        def do_GET(self):
            parsed = urlparse(self.path)
            if parsed.path != "/status":
                self._send_json(404, {"error": "not_found"})
                return
            qs = parse_qs(parsed.query)
            persona_id = (qs.get("persona") or [""])[0].strip()
            net = check_pc_mobile_network(force=False)
            with SESSIONS_LOCK:
                sessions_map = {pid: _public_session_view(s) for pid, s in SESSIONS.items()}
                selected = sessions_map.get(persona_id) if persona_id else None
            self._send_json(200, {
                "client_installed": True,
                "local_connected": True,
                "mobile_4g": net["is_mobile"],
                "isp": net["isp"],
                "ip_masked": net["ip_masked"],
                "city": net["city"],
                "net_error": net["error"],
                "session": selected,
                "sessions": sessions_map,
            })

        def do_POST(self):
            origin = self.headers.get("Origin")
            if origin and origin not in ALLOWED_ORIGINS:
                self._send_json(403, {"error": "forbidden_origin"})
                return
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0 or length > 65536:
                self._send_json(400, {"error": "invalid_body"})
                return
            try:
                data = json.loads(self.rfile.read(length))
            except Exception:
                self._send_json(400, {"error": "invalid_json"})
                return

            if self.path == "/connect":
                try:
                    persona_id = str(UUID(str(data.get("persona_id") or "")))
                except Exception:
                    self._send_json(400, {"error": "invalid_persona"})
                    return
                gw = str(data.get("gateway_origin") or "")
                ticket = str(data.get("ticket") or "")
                if not re.match(r"^https://[a-z0-9.-]+(?::[0-9]+)?$", gw, re.I) or "." not in ticket:
                    self._send_json(400, {"error": "invalid_ticket_payload"})
                    return
                try:
                    view = _start_persona_session(
                        persona_id,
                        str(data.get("persona_name") or ""),
                        gw,
                        ticket,
                        str(data.get("account_id") or ""),
                        local_port,
                    )
                    self._send_json(200 if view["ok"] else 409, {"ok": view["ok"], "session": view})
                except Exception as exc:
                    self._send_json(502, {"ok": False, "error": f"Falha ao conectar túnel: {exc}"})
                return

            if self.path == "/disconnect":
                persona_id = str(data.get("persona_id") or "").strip()
                with SESSIONS_LOCK:
                    if data.get("all"):
                        for pid in list(SESSIONS.keys()):
                            _stop_session_locked(pid, "Desconectado pelo usuário.")
                    elif persona_id:
                        _stop_session_locked(persona_id, "Desconectado pelo usuário.")
                self._send_json(200, {"ok": True})
                return

            if self.path == "/account_reset":
                new_account = str(data.get("account_id") or "")
                with SESSIONS_LOCK:
                    for pid, sess in list(SESSIONS.items()):
                        if not new_account or sess.get("account_id") != new_account:
                            _stop_session_locked(pid, "Sessão encerrada por troca/saída de conta.")
                            SESSIONS.pop(pid, None)
                self._send_json(200, {"ok": True})
                return

            self._send_json(404, {"error": "not_found"})

    return LocalApiHandler


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--status-port", type=int, default=47820)
    args = parser.parse_args()

    local_srv = ThreadedProxy(("127.0.0.1", 0), LocalRelayProxy)
    local_port = local_srv.server_address[1]
    threading.Thread(target=local_srv.serve_forever, daemon=True).start()

    api_srv = http.server.ThreadingHTTPServer(("127.0.0.1", args.status_port), make_handler(local_port))
    print(f"[GhostTunnel 4G/5G] Cliente local ativo em http://127.0.0.1:{args.status_port} (sem token em CLI)", flush=True)
    api_srv.serve_forever()


if __name__ == "__main__":
    main()
