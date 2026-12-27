#!/usr/bin/env python3
"""GhostTunnel 4G: routes the PC's mobile 4G/5G connection into a GhostPhone Cloud Android
via reverse HTTP/CONNECT tunnel while keeping direct Hetzner egress blocked."""
import argparse
import http.server
import json
import re
import select
import socket
import socketserver
import subprocess
import threading
import time
import urllib.request
from uuid import UUID

MOBILE_KEYWORDS = (
    "vivo", "claro", "tim", "telefonica", "telefônica", "oi ", "algar",
    "brisanet", "mobile", "cellular", "lte", "4g", "5g", "t-mobile", "verizon", "at&t"
)

STATE = {
    "ok": False,
    "mobile_4g": False,
    "tunnel_connected": False,
    "ip": "",
    "isp": "",
    "city": "",
    "persona": "",
    "error": "Aguardando verificação 4G..."
}


def check_pc_mobile_network():
    raw = subprocess.check_output(["curl", "-sS", "--max-time", "8", "https://ipwho.is/"], text=True)
    data = json.loads(raw)
    ip = str(data.get("ip") or "")
    conn = data.get("connection") or {}
    isp = str(conn.get("isp") or conn.get("org") or "")
    city = str(data.get("city") or "")
    isp_low = f"{isp} {conn.get('org', '')}".lower()
    is_mobile = any(k in isp_low for k in MOBILE_KEYWORDS)
    return {"ip": ip, "isp": isp, "city": city, "is_mobile": is_mobile}


class ProxyHandler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):
        return

    def do_CONNECT(self):
        host, _, port_str = self.path.partition(":")
        port = int(port_str or 443)
        try:
            remote = socket.create_connection((host, port), timeout=15)
        except OSError as exc:
            self.send_error(502, str(exc))
            return
        self.send_response(200, "Connection Established")
        self.end_headers()
        self._relay(self.connection, remote)

    def do_GET(self):
        self._forward_http()

    def do_POST(self):
        self._forward_http()

    def do_HEAD(self):
        self._forward_http()

    def _forward_http(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length > 0 else None
        req = urllib.request.Request(self.path, data=body, method=self.command)
        for k, v in self.headers.items():
            if k.lower() not in ("proxy-connection", "host"):
                req.add_header(k, v)
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                self.send_response(resp.status)
                for k, v in resp.headers.items():
                    if k.lower() not in ("transfer-encoding", "connection"):
                        self.send_header(k, v)
                self.end_headers()
                self.wfile.write(resp.read())
        except Exception as exc:
            self.send_error(502, str(exc))

    @staticmethod
    def _relay(a, b):
        sockets = [a, b]
        try:
            while True:
                readable, _, _ = select.select(sockets, [], [], 60)
                if not readable:
                    break
                for s in readable:
                    data = s.recv(65536)
                    if not data:
                        return
                    target = b if s is a else a
                    target.sendall(data)
        except OSError:
            pass
        finally:
            try:
                b.close()
            except OSError:
                pass


class ThreadedProxyServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True


class StatusHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        return

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_GET(self):
        if self.path != "/status":
            self.send_response(404)
            self.end_headers()
            return
        payload = json.dumps(STATE).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--ssh-host", required=True)
    parser.add_argument("--persona", required=True, type=UUID)
    parser.add_argument("--remote-port", type=int, default=18900)
    parser.add_argument("--status-port", type=int, default=47820)
    parser.add_argument("--allow-any", action="store_true", help="Dev only: allow non-4G ISP")
    args = parser.parse_args()

    if not re.fullmatch(r"[a-zA-Z0-9_.-]+@[a-zA-Z0-9_.-]+", args.ssh_host):
        parser.error("Informe --ssh-host no formato usuario@host")

    STATE["persona"] = str(args.persona)
    status_srv = http.server.ThreadingHTTPServer(("127.0.0.1", args.status_port), StatusHandler)
    threading.Thread(target=status_srv.serve_forever, daemon=True).start()
    print(f"[GhostTunnel 4G] Status local em http://127.0.0.1:{args.status_port}/status", flush=True)

    net = check_pc_mobile_network()
    STATE.update({"ip": net["ip"], "isp": net["isp"], "city": net["city"], "mobile_4g": net["is_mobile"]})
    if not net["is_mobile"] and not args.allow_any:
        STATE["error"] = f"Wi-Fi/Fibra detectado ({net['isp']}). Conecte o PC no 4G/5G do celular!"
        raise SystemExit(STATE["error"])

    local_port = free_port()
    proxy_srv = ThreadedProxyServer(("127.0.0.1", local_port), ProxyHandler)
    threading.Thread(target=proxy_srv.serve_forever, daemon=True).start()

    container = f"ghostphone-cloud-{args.persona.hex}"
    setup_cmd = (
        f"PORT=$(docker port {container} 5555/tcp | head -n1); "
        f"CIP=$(docker inspect --format '{{{{range .NetworkSettings.Networks}}}}{{{{.IPAddress}}}}{{{{end}}}}' {container}); "
        f"GW=$(docker inspect --format '{{{{range .NetworkSettings.Networks}}}}{{{{.Gateway}}}}{{{{end}}}}' {container}); "
        f"PID=$(docker inspect --format '{{{{.State.Pid}}}}' {container}); "
        f"GW=${{GW:-172.17.0.1}}; "
        f"adb connect $PORT >/dev/null && "
        f"adb -s $PORT shell settings put global http_proxy $GW:{args.remote_port} && "
        f"(iptables -C DOCKER-USER -s $CIP -d $GW -j ACCEPT 2>/dev/null || iptables -I DOCKER-USER 1 -s $CIP -d $GW -j ACCEPT) && "
        f"(iptables -C DOCKER-USER -s $CIP ! -d $GW -j DROP 2>/dev/null || iptables -I DOCKER-USER 2 -s $CIP ! -d $GW -j DROP) && "
        f"(nsenter -t $PID -n nft list table inet ghost_privacy >/dev/null 2>&1 && "
        f"nsenter -t $PID -n sh -c 'for h in $(nft -a list chain inet ghost_privacy outgoing | awk \"/ghosttunnel/{{print \\$NF}}\"); do nft delete rule inet ghost_privacy outgoing handle $h; done; "
        f"H=$(nft -a list chain inet ghost_privacy outgoing | awk \"/drop/ && !/policy drop/ {{print \\$NF; exit}}\"); "
        f"if [ -n \"$H\" ]; then nft insert rule inet ghost_privacy outgoing position $H ip daddr '$GW' tcp dport {args.remote_port} accept comment \\\"ghosttunnel\\\"; fi' || true)"
    )
    teardown_cmd = (
        f"PORT=$(docker port {container} 5555/tcp | head -n1); "
        f"PID=$(docker inspect --format '{{{{.State.Pid}}}}' {container} 2>/dev/null || true); "
        f"[ -n \"$PID\" ] && nsenter -t $PID -n sh -c 'for h in $(nft -a list chain inet ghost_privacy outgoing 2>/dev/null | awk \"/ghosttunnel/{{print \\$NF}}\"); do nft delete rule inet ghost_privacy outgoing handle $h; done' || true; "
        f"adb connect $PORT >/dev/null && adb -s $PORT shell settings put global http_proxy :0 || true"
    )

    ssh_proc = subprocess.Popen([
        "ssh", "-N", "-o", "BatchMode=yes", "-o", "ExitOnForwardFailure=yes",
        "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=4",
        "-R", f"172.17.0.1:{args.remote_port}:127.0.0.1:{local_port}",
        args.ssh_host,
    ])
    try:
        time.sleep(1.5)
        if ssh_proc.poll() is not None:
            raise RuntimeError("Falha ao abrir túnel reverso SSH na VPS")
        subprocess.run(["ssh", "-o", "BatchMode=yes", args.ssh_host, setup_cmd], check=True, timeout=20)
        STATE.update({"ok": True, "tunnel_connected": True, "error": ""})
        print(f"[GhostTunnel 4G] Conectado! {net['isp']} ({net['ip']}) -> {container} (Hetzner direta bloqueada)", flush=True)
        ssh_proc.wait()
    finally:
        STATE["tunnel_connected"] = False
        STATE["ok"] = False
        ssh_proc.terminate()
        subprocess.run(["ssh", "-o", "BatchMode=yes", args.ssh_host, teardown_cmd], capture_output=True, timeout=10)


if __name__ == "__main__":
    main()
