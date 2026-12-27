#!/usr/bin/env python3
"""Loopback launcher for the owner's Leninha Android Cloud on macOS."""
import json
import os
import socket
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.request import Request, urlopen

ORIGIN = "https://www.ghostlens.cloud"
SERVER = "root@204.168.235.202"
SERIAL = "127.0.0.1:5555"
ADB_PORT = 15037
STREAM_PORT = 27193
ADB = "/opt/homebrew/bin/adb"
SCRCPY = "/opt/homebrew/bin/scrcpy"
CONTROLS = "/private/tmp/gl-ghostphone-native-controls"
player = None
controls = None
tunnel = None
control_path = None
opening = threading.Lock()


def renew_phone():
    result = subprocess.check_output([
        "/usr/bin/ssh", "-S", control_path, "-o", "BatchMode=yes", SERVER,
        "curl -fsS --max-time 15 -H 'Content-Type: application/json' "
        "--data '{\"persona_id\":\"persona_01\"}' http://127.0.0.1:9090/api/persona/start"
    ], timeout=20)
    if json.loads(result).get("result", {}).get("status") != "started":
        raise OSError("A VPS não iniciou o Android da Leninha")


def wait_for_android(environment):
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        try:
            result = subprocess.run([ADB, "-s", SERIAL, "shell", "getprop", "sys.boot_completed"],
                                    env=environment, capture_output=True, timeout=3)
            if result.returncode == 0 and result.stdout.strip() == b"1":
                return
        except subprocess.TimeoutExpired:
            pass
        subprocess.run(["/usr/bin/ssh", "-S", control_path, "-o", "BatchMode=yes",
                        SERVER, "adb", "connect", SERIAL], capture_output=True, timeout=5)
        time.sleep(1)
    raise OSError("O Android da Leninha ainda está inicializando")


def open_in_background():
    try:
        open_phone()
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        print(f"Falha ao abrir a Leninha: {error}", flush=True)
    finally:
        opening.release()


def maintain_active_viewer():
    while True:
        time.sleep(60)
        if player is not None and player.poll() is None and opening.acquire(blocking=False):
            try:
                renew_phone()
            except (OSError, ValueError, subprocess.SubprocessError) as error:
                print(f"Falha ao renovar atividade: {error}", flush=True)
            finally:
                opening.release()


def adb_command(args):
    if "forward" not in args:
        os.execv(ADB, [ADB, *args])

    forward = args[args.index("forward") + 1:]
    if forward == ["--remove", f"tcp:{STREAM_PORT}"] or (
        len(forward) == 2 and forward[0] == f"tcp:{STREAM_PORT}"
        and forward[1].startswith("localabstract:scrcpy_")
        and forward[1].removeprefix("localabstract:scrcpy_").isalnum()
    ):
        control = os.environ.get("GHOSTPHONE_SSH_CONTROL")
        if not control:
            raise SystemExit(2)
        os.execv("/usr/bin/ssh", ["ssh", "-S", control, "-o", "BatchMode=yes", SERVER,
                                  "adb", "-s", SERIAL, "forward", *forward])
    raise SystemExit(2)


def prepare_tunnel():
    global tunnel
    if tunnel is None or tunnel.poll() is not None:
        tunnel = subprocess.Popen([
            "/usr/bin/ssh", "-MNT", "-S", control_path, "-o", "BatchMode=yes",
            "-o", "ExitOnForwardFailure=yes", "-o", "ConnectTimeout=4",
            "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=2",
            "-L", f"127.0.0.1:{ADB_PORT}:127.0.0.1:5037",
            "-L", f"127.0.0.1:{STREAM_PORT}:127.0.0.1:{STREAM_PORT}", SERVER
        ])
    for _ in range(40):
        if tunnel.poll() is not None:
            raise OSError("Túnel do GhostPhone indisponível")
        try:
            with socket.create_connection(("127.0.0.1", ADB_PORT), timeout=0.1):
                return
        except OSError:
            time.sleep(0.1)
    raise OSError("O túnel do GhostPhone não respondeu")


def open_phone():
    global player, controls
    prepare_tunnel()
    environment = {**os.environ, "ADB": str(Path(__file__).resolve()),
                   "ADB_SERVER_SOCKET": f"tcp:127.0.0.1:{ADB_PORT}",
                   "GHOSTPHONE_SSH_CONTROL": control_path}
    if player is None or player.poll() is not None:
        started = time.monotonic()
        renew_phone()
        wait_for_android(environment)
        print(f"Android pronto em {time.monotonic() - started:.1f} s", flush=True)
        player = subprocess.Popen([
            SCRCPY, "-s", SERIAL, "--force-adb-forward", f"--port={STREAM_PORT}",
            "--tunnel-host=127.0.0.1", f"--tunnel-port={STREAM_PORT}",
            "--window-title=GhostPhone™ • Leninha", "--always-on-top", "--window-width=440",
            "--window-x=40", "--window-y=85", "--max-fps=60", "--no-audio"
        ], env=environment)
    if (controls is None or controls.poll() is not None) and os.access(CONTROLS, os.X_OK):
        controls = subprocess.Popen([CONTROLS, str(player.pid)], env=environment)


class Bridge(BaseHTTPRequestHandler):
    def reply(self, status, payload=None):
        self.send_response(status)
        if self.headers.get("Origin") == ORIGIN:
            self.send_header("Access-Control-Allow-Origin", ORIGIN)
            self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Authorization")
            self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        if payload is not None:
            self.wfile.write(json.dumps(payload).encode())

    def do_OPTIONS(self):
        self.reply(204 if self.headers.get("Origin") == ORIGIN and self.path == "/open" else 403)

    def do_POST(self):
        auth = self.headers.get("Authorization", "")
        if self.path != "/open" or self.headers.get("Origin") != ORIGIN or not auth.startswith("Bearer "):
            return self.reply(403, {"opened": False})
        request = Request(f"{ORIGIN}/api/wavespeed_proxy",
                          data=b'{"action":"ghostphone_leninha_cloud"}',
                          headers={"Authorization": auth, "Content-Type": "application/json"})
        try:
            with urlopen(request, timeout=4) as result:
                destination = json.load(result)
            if destination.get("persona_id") != "persona_01" or destination.get("port") != 5555:
                return self.reply(403, {"opened": False})
            if opening.acquire(blocking=False):
                threading.Thread(target=open_in_background, daemon=True).start()
        except (OSError, ValueError, subprocess.SubprocessError):
            return self.reply(503, {"opened": False})
        self.reply(200, {"opened": True})


if __name__ == "__main__":
    import sys

    if len(sys.argv) > 1:
        adb_command(sys.argv[1:])
    else:
        with tempfile.TemporaryDirectory(prefix="gl-phone-", dir="/private/tmp") as working:
            control_path = str(Path(working) / "ssh")
            try:
                try:
                    prepare_tunnel()
                except OSError as error:
                    print(error, flush=True)
                threading.Thread(target=maintain_active_viewer, daemon=True).start()
                HTTPServer(("127.0.0.1", 4455), Bridge).serve_forever()
            finally:
                for process in (controls, player, tunnel):
                    if process is not None and process.poll() is None:
                        process.terminate()
