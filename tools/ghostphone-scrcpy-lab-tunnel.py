#!/usr/bin/env python3
"""Open a localhost-only scrcpy session to one explicitly identified QA Android."""
import argparse
import os
import re
import socket
import subprocess
import tempfile
from pathlib import Path
from uuid import UUID


def available_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--ssh-host", required=True)
    parser.add_argument("--qa-persona", required=True, type=UUID)
    args = parser.parse_args()
    if not re.fullmatch(r"[a-zA-Z0-9_.-]+@[a-zA-Z0-9_.-]+", args.ssh_host):
        parser.error("Informe o host SSH no formato usuario@host")

    persona = str(args.qa_persona)
    container = "ghostphone-cloud-" + args.qa_persona.hex
    lookup = (
        f"test \"$(docker inspect --format '{{{{index .Config.Labels \"ghostlens.cloud.persona\"}}}}' "
        f"{container})\" = {persona} && docker port {container} 5555/tcp"
    )
    remote = subprocess.check_output(
        ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", args.ssh_host, lookup],
        text=True, timeout=20,
    ).strip()
    if not re.fullmatch(r"127\.0\.0\.1:[0-9]+", remote) or remote == "127.0.0.1:5555":
        raise RuntimeError("O Android QA precisa estar ligado em uma porta gerenciada privada")

    adb_port, forwarded_port = available_port(), available_port()
    while forwarded_port == adb_port:
        forwarded_port = available_port()
    serial = f"127.0.0.1:{forwarded_port}"
    env = {**os.environ, "ADB_SERVER_SOCKET": f"tcp:127.0.0.1:{adb_port}"}

    with tempfile.TemporaryDirectory(prefix="ghostphone-lab-") as directory:
        control = str(Path(directory) / "ssh")
        ssh = ["ssh", "-S", control]

        def ensure_tunnel():
            chk = subprocess.run([*ssh, "-O", "check", args.ssh_host], capture_output=True, timeout=5)
            if chk.returncode == 0:
                return
            subprocess.run([
                *ssh, "-M", "-fNT", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10",
                "-o", "ExitOnForwardFailure=yes", "-o", "TCPKeepAlive=yes",
                "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=6",
                "-L", serial + ":" + remote, args.ssh_host,
            ], check=True, timeout=40)

        ensure_tunnel()
        adb_started = False
        try:
            # Keep this daemon independent from any other scrcpy or ADB session.
            clean_env = {k: v for k, v in os.environ.items() if k != "ADB_SERVER_SOCKET"}
            subprocess.run(["adb", "-P", str(adb_port), "start-server"], env=clean_env, check=True, timeout=12)
            adb_started = True
            while True:
                ensure_tunnel()
                subprocess.run(["adb", "connect", serial], env=env, check=True, timeout=12)
                state = subprocess.check_output(["adb", "-s", serial, "get-state"], env=env, text=True, timeout=8)
                if state.strip() != "device":
                    raise RuntimeError("ADB não confirmou o Android QA")
                proc = subprocess.run([
                    "scrcpy", "--serial", serial, "--window-title", "GhostPhone Laboratório · 20 FPS",
                    "--max-fps", "20", "--video-bit-rate", "5M", "--no-audio", "--keyboard=sdk", "--stay-awake",
                ], env=env)
                # Exit code 0 means the user closed the window intentionally; non-zero means tunnel/ADB drop.
                if proc.returncode == 0:
                    break
                subprocess.run(["adb", "disconnect", serial], env=env, capture_output=True, timeout=5)
        finally:
            try:
                if adb_started:
                    subprocess.run(["adb", "kill-server"], env=env, capture_output=True, timeout=8)
            finally:
                subprocess.run([*ssh, "-O", "exit", args.ssh_host], capture_output=True, timeout=8)


if __name__ == "__main__":
    main()
