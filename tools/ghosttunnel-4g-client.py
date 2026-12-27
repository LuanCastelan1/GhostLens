#!/usr/bin/env python3
"""Zero-SSH Multi-Client GhostTunnel 4G for any GhostLens user & persona.
Routes the client PC's 4G/5G connection over HTTPS to their Cloud Android container."""
import argparse
import base64
import http.server
import json
import queue
import socket
import socketserver
import subprocess
import threading
import time
from uuid import UUID

MOBILE_KEYWORDS = (
    "vivo", "claro", "tim", "telefonica", "telefônica", "oi ", "algar",
    "brisanet", "mobile", "cellular", "lte", "4g", "5g", "t-mobile", "verizon", "at&t"
)
STATE = {"ok": False, "mobile_4g": False, "tunnel_connected": False, "ip": "", "isp": "", "city": "", "persona": "", "error": ""}


def curl_json(url, method="GET", headers=None, payload=None, timeout=25):
    cmd = ["curl", "-sS", "--max-time", str(timeout), "-X", method]
    for k, v in (headers or {}).items():
        cmd += ["-H", f"{k}: {v}"]
    if payload is not None:
        cmd += ["-d", json.dumps(payload)]
    cmd.append(url)
    raw = subprocess.check_output(cmd, text=True)
    return json.loads(raw)


def check_pc_mobile_network():
    data = curl_json("https://ipwho.is/", timeout=10)
    conn = data.get("connection") or {}
    isp = str(conn.get("isp") or conn.get("org") or "")
    isp_low = f"{isp} {conn.get('org', '')}".lower()
    return {
        "ip": str(data.get("ip") or ""),
        "isp": isp,
        "city": str(data.get("city") or ""),
        "is_mobile": any(k in isp_low for k in MOBILE_KEYWORDS),
    }


class StatusHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        return

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.end_headers()

    def do_GET(self):
        if self.path != "/status":
            self.send_response(404)
            self.end_headers()
            return
        body = json.dumps(STATE).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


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
        import select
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


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--api", default="https://www.ghostlens.cloud/api/wavespeed_proxy")
    parser.add_argument("--token", required=True, help="Token de acesso do cliente no GhostLens")
    parser.add_argument("--persona", required=True, type=UUID, help="UUID da persona Cloud")
    parser.add_argument("--status-port", type=int, default=47820)
    args = parser.parse_args()

    STATE["persona"] = str(args.persona)
    threading.Thread(
        target=http.server.ThreadingHTTPServer(("127.0.0.1", args.status_port), StatusHandler).serve_forever,
        daemon=True,
    ).start()

    net = check_pc_mobile_network()
    STATE.update({"ip": net["ip"], "isp": net["isp"], "city": net["city"], "mobile_4g": net["is_mobile"]})
    if not net["is_mobile"]:
        STATE["error"] = f"Wi-Fi/Fibra detectado ({net['isp']}). Conecte o PC no 4G/5G!"
        raise SystemExit(STATE["error"])

    local_srv = ThreadedProxy(("127.0.0.1", 0), LocalRelayProxy)
    local_port = local_srv.server_address[1]
    threading.Thread(target=local_srv.serve_forever, daemon=True).start()

    tk = curl_json(
        args.api, "POST",
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {args.token}"},
        payload={"action": "ghostphone_tunnel_ticket", "persona_id": str(args.persona)},
    )
    gw = tk["gateway_origin"].rstrip("/")
    reg = curl_json(f"{gw}/tunnel_register", "POST", headers={"Content-Type": "application/json"}, payload={"ticket": tk["ticket"]})
    tid = reg["tunnel_id"]
    STATE.update({"ok": True, "tunnel_connected": True, "error": ""})
    print(f"[GhostTunnel 4G] Conectado sem SSH! {net['isp']} ({net['ip']}) -> {tk.get('persona_name')} (porta {reg['port']})", flush=True)

    push_q = queue.Queue()
    local_conns = {}

    def pusher():
        while STATE["tunnel_connected"]:
            batch = []
            try:
                batch.append(push_q.get(timeout=0.05))
                while len(batch) < 16 and not push_q.empty():
                    batch.append(push_q.get_nowait())
            except queue.Empty:
                continue
            try:
                curl_json(f"{gw}/tunnel_push", "POST", headers={"Content-Type": "application/json"}, payload={"tunnel_id": tid, "events": batch})
            except Exception:
                pass

    threading.Thread(target=pusher, daemon=True).start()

    try:
        while True:
            res = curl_json(f"{gw}/tunnel_pull", "POST", headers={"Content-Type": "application/json"}, payload={"tunnel_id": tid}, timeout=25)
            for ev in res.get("events", []):
                cid, op = ev.get("cid"), ev.get("op")
                if op == "open":
                    s = socket.create_connection(("127.0.0.1", local_port), timeout=10)
                    local_conns[cid] = s

                    def _pump(sock=s, c_id=cid):
                        try:
                            while True:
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
                        pass
                elif op == "close" and cid in local_conns:
                    try:
                        local_conns.pop(cid).close()
                    except OSError:
                        pass
    finally:
        STATE["tunnel_connected"] = False
        STATE["ok"] = False
        try:
            curl_json(f"{gw}/tunnel_close", "POST", headers={"Content-Type": "application/json"}, payload={"tunnel_id": tid}, timeout=5)
        except Exception:
            pass


if __name__ == "__main__":
    main()
