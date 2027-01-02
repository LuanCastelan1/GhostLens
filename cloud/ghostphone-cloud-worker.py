#!/usr/bin/env python3
"""Provision stopped Androids from the GhostPhone queue on one ARM64 VPS."""
import argparse
import shlex
import fcntl
import hashlib
import json
import os
import re
from pathlib import Path
from datetime import datetime, timezone
from urllib.parse import urlencode
import subprocess
import time
import threading
from urllib.request import Request, urlopen
from uuid import UUID

IMAGE = "hrtrex/redroid:12.0.0_arm64-latest"
MEMORY_MIB = 3072
CPU_LIMIT = 3
_token = None
_token_until = 0
_token_lock = threading.Lock()

LOCK_FILE = "/run/lock/ghostphone-cloud-start.lock"
LEASE_DIR = Path("/run/ghostphone-cloud")
IDLE_SECONDS = 1200
APP_CATALOG_LABEL = "ghostlens.cloud.social-apps"
SOCIAL_PACKAGES = ("com.instagram.android", "com.zhiliaoapp.musically")


def docker(*args):
    return subprocess.run(["docker", *args], check=True, capture_output=True, text=True, timeout=60).stdout.strip()


def inspect(name):
    result = subprocess.run(["docker", "inspect", "--type", "container", name],
                            capture_output=True, text=True, timeout=10)
    if result.returncode:
        if "No such" in result.stderr:
            return None
        raise RuntimeError("Docker não respondeu à consulta de estado")
    return json.loads(result.stdout)[0]


def phone_name(persona):
    return "ghostphone-cloud-" + UUID(persona).hex


REAL_DEVICES = [
    ("samsung", "samsung", "SM-S918B", "dm3q", "dm3qxxx"),
    ("samsung", "samsung", "SM-S921B", "e1q", "e1qxxx"),
    ("samsung", "samsung", "SM-S908B", "b0q", "b0qxxx"),
    ("Xiaomi", "Xiaomi", "23127PN0CG", "houji", "houji_global"),
    ("Redmi", "Xiaomi", "2312DRA50G", "emerald", "emerald_global"),
    ("motorola", "motorola", "XT2301-4", "rtwo", "rtwo_g"),
    ("OnePlus", "OnePlus", "CPH2581", "waffle", "waffle"),
    ("Google", "Google", "Pixel 8 Pro", "husky", "husky"),
]


def device_props_for(persona):
    brand, mfg, model, device, prod_name = REAL_DEVICES[UUID(persona).int % len(REAL_DEVICES)]
    fp = f"{brand}/{prod_name}/{device}:13/TP1A.220624.014/1001:user/release-keys"
    return [
        f"ro.product.brand={brand}",
        f"ro.product.manufacturer={mfg}",
        f"ro.product.model={model}",
        f"ro.product.device={device}",
        f"ro.product.name={prod_name}",
        f"ro.product.system.brand={brand}",
        f"ro.product.system.manufacturer={mfg}",
        f"ro.product.system.model={model}",
        f"ro.product.system.device={device}",
        f"ro.product.system.name={prod_name}",
        f"ro.product.vendor.brand={brand}",
        f"ro.product.vendor.manufacturer={mfg}",
        f"ro.product.vendor.model={model}",
        f"ro.product.vendor.device={device}",
        f"ro.product.vendor.name={prod_name}",
        f"ro.product.odm.brand={brand}",
        f"ro.product.odm.manufacturer={mfg}",
        f"ro.product.odm.model={model}",
        f"ro.product.odm.device={device}",
        f"ro.product.odm.name={prod_name}",
        f"ro.product.product.brand={brand}",
        f"ro.product.product.manufacturer={mfg}",
        f"ro.product.product.model={model}",
        f"ro.product.product.device={device}",
        f"ro.product.product.name={prod_name}",
        f"ro.product.system_ext.brand={brand}",
        f"ro.product.system_ext.manufacturer={mfg}",
        f"ro.product.system_ext.model={model}",
        f"ro.product.system_ext.device={device}",
        f"ro.product.system_ext.name={prod_name}",
        f"ro.product.vendor_dlkm.brand={brand}",
        f"ro.product.vendor_dlkm.manufacturer={mfg}",
        f"ro.product.vendor_dlkm.model={model}",
        f"ro.product.vendor_dlkm.device={device}",
        f"ro.product.vendor_dlkm.name={prod_name}",
        f"ro.build.product={device}",
        f"ro.build.flavor={prod_name}-user",
        "ro.build.host=build-host",
        f"ro.build.display.id=TP1A.220624.014.{prod_name}",
        f"ro.build.description={prod_name}-user 13 TP1A.220624.014 1001 release-keys",
        f"ro.build.fingerprint={fp}",
        f"ro.system.build.fingerprint={fp}",
        f"ro.system_ext.build.fingerprint={fp}",
        f"ro.vendor.build.fingerprint={fp}",
        f"ro.vendor_dlkm.build.fingerprint={fp}",
        f"ro.odm.build.fingerprint={fp}",
        f"ro.product.build.fingerprint={fp}",
        "ro.build.tags=release-keys",
        "ro.build.type=user",
        "ro.system.build.tags=release-keys",
        "ro.system.build.type=user",
        "ro.system_ext.build.tags=release-keys",
        "ro.system_ext.build.type=user",
        "ro.vendor.build.tags=release-keys",
        "ro.vendor.build.type=user",
        "ro.vendor_dlkm.build.tags=release-keys",
        "ro.vendor_dlkm.build.type=user",
        "ro.odm.build.tags=release-keys",
        "ro.odm.build.type=user",
        "ro.product.build.tags=release-keys",
        "ro.product.build.type=user",
        "ro.kernel.qemu=0",
        "ro.boot.verifiedbootstate=green",
        "ro.boot.flash.locked=1",
        "gsm.sim.operator.numeric=72406",
        "gsm.operator.numeric=72406",
        "gsm.operator.alpha=VIVO",
        "gsm.sim.operator.alpha=VIVO",
        "gsm.sim.operator.iso-country=br",
        "gsm.operator.iso-country=br",
        "gsm.network.type=LTE",
        "pm.dexopt.disable_bg_dexopt=true",
        "ro.logd.size=64K",
    ]


def provision(persona):
    name = phone_name(persona)
    instance = inspect(name)
    if instance:
        if instance["Config"]["Labels"].get("ghostlens.cloud.persona") != str(UUID(persona)):
            raise RuntimeError("Container existente pertence a outra persona")
        return name
    app_labels = ["--label", APP_CATALOG_LABEL + "=managed"] if os.getenv("GHOSTPHONE_APP_CATALOG") else []
    lxcfs_args = ["--volume", "/var/lib/lxcfs/proc/meminfo:/proc/meminfo:ro"] if Path("/var/lib/lxcfs/proc/meminfo").exists() else []
    docker("create", "--name", name, "--restart", "no", *app_labels,
           "--label", "ghostlens.first-home=1",
           "--label", "ghostlens.cloud.persona=" + str(UUID(persona)),
           "--memory", f"{MEMORY_MIB}m", "--memory-swap", f"{MEMORY_MIB + 1536}m", "--cpus", str(CPU_LIMIT),
           *lxcfs_args,
           "--mount", f"type=volume,source={name}-data,target=/data",
           "--publish", "127.0.0.1::5555", "--privileged", IMAGE,
           "androidboot.hardware=redroid", "androidboot.redroid_width=720",
           "androidboot.redroid_height=1280", "androidboot.redroid_dpi=320",
           "androidboot.redroid_fps=30", "androidboot.redroid_gpu_mode=guest",
           "androidboot.use_memfd=1", *device_props_for(persona))
    return name


def initialize_home(name):
    # Only newly provisioned phones, once. Never clear a user credential.
    if (inspect(name)["Config"]["Labels"] or {}).get("ghostlens.first-home") != "1":
        return
    shell = ("exec", name, "/system/bin/sh", "-c")
    marker = "/data/local/tmp/.ghostlens-home-v1"
    if docker(*shell, f"test ! -f {marker} || echo done") == "done":
        return
    for _ in range(6):
        policy = docker(*shell, "dumpsys window policy")
        if "secure=false" in policy.split():
            break
        time.sleep(0.5)
    if "secure=false" not in policy.split():
        print("Initial Home skipped: secure or unknown keyguard", flush=True)
        return
    docker(*shell, "cmd lock_settings set-disabled true")
    if docker(*shell, "cmd lock_settings get-disabled") != "true":
        print("Android não confirmou a desativação do bloqueio inicial", flush=True)
        return
    docker(*shell, "settings put global window_animation_scale 0; settings put global transition_animation_scale 0; settings put global animator_duration_scale 0; device_config put activity_manager max_cached_processes 8 || true")
    docker(*shell, f"input keyevent KEYCODE_WAKEUP && input keyevent KEYCODE_HOME && touch {marker}")


def cpu_idle():
    def counters():
        fields = list(map(int, Path("/proc/stat").read_text().splitlines()[0].split()[1:9]))
        return sum(fields), fields[3]
    total, idle = counters()
    time.sleep(0.5)
    end, end_idle = counters()
    return (os.cpu_count() or 1) * (end_idle - idle) / max(1, end - total)


def sync_social_apps(name):
    instance = inspect(name)
    if instance["Config"]["Labels"].get(APP_CATALOG_LABEL) != "managed":
        return
    catalog_env = os.environ.get("GHOSTPHONE_APP_CATALOG", "").strip()
    if not catalog_env:
        return
    catalog = Path(catalog_env).resolve(strict=True)
    bundles = json.loads(catalog.read_text(encoding="utf-8"))
    endpoint = docker("port", name, "5555/tcp")
    if not re.fullmatch(r"127\.0\.0\.1:[0-9]+", endpoint) or endpoint == "127.0.0.1:5555":
        raise RuntimeError("Porta ADB inválida para o Android provisionado")
    subprocess.run(["adb", "connect", endpoint], check=True, capture_output=True, timeout=10)
    adb = ["adb", "-s", endpoint]

    def version(package):
        result = subprocess.run([*adb, "shell", "dumpsys", "package", package], check=True,
                                capture_output=True, text=True, timeout=10)
        match = re.search(r"\bversionCode=(\d+)", result.stdout)
        return int(match.group(1)) if match else 0

    for package in SOCIAL_PACKAGES:
        bundle = bundles[package]
        expected = bundle["version_code"]
        if type(expected) is not int or expected <= 0:
            raise ValueError("Versão inválida no catálogo de apps")
        if version(package) >= expected:
            continue
        files = []
        for entry in bundle["files"]:
            apk = (catalog.parent / entry["file"]).resolve(strict=True)
            if not apk.is_relative_to(catalog.parent) or apk.suffix != ".apk":
                raise ValueError("Arquivo fora do catálogo de apps")
            with apk.open("rb") as file:
                digest = hashlib.sha256()
                for chunk in iter(lambda: file.read(1024 * 1024), b""):
                    digest.update(chunk)
            if digest.hexdigest() != entry["sha256"]:
                raise ValueError("Arquivo do catálogo não confere")
            files.append(str(apk))
        if not files:
            raise ValueError("Pacote sem arquivos no catálogo de apps")
        action = "install" if len(files) == 1 else "install-multiple"
        subprocess.run([*adb, action, "-r", *files], check=True, capture_output=True, timeout=120)
        if version(package) != expected:
            raise RuntimeError("Versão instalada difere do catálogo de apps")


def start(name):
    # Serialize the check and start on this host so concurrent requests cannot both reserve the last slot.
    with open(LOCK_FILE, "a", encoding="utf-8") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        instance = inspect(name)
        if not instance:
            raise RuntimeError("Android ainda não provisionado")
        if not instance["State"]["Running"]:
            active = docker("ps", "--filter", "label=ghostlens.cloud.persona", "--format", "{{.ID}}")
            available = next(int(line.split()[1]) // 1024 for line in
                             Path("/proc/meminfo").read_text().splitlines() if line.startswith("MemAvailable:"))
            # Extra running capacity does not increase guaranteed checkout inventory.
            runtime_slots = int(os.getenv("GHOSTPHONE_RUNTIME_SLOTS") or os.getenv("GHOSTPHONE_ACTIVE_SLOTS", "1"))
            if active and len(active.splitlines()) >= max(1, runtime_slots):
                return "waiting_slots"
            if available < MEMORY_MIB + 768:
                return "waiting_ram"
            if cpu_idle() < CPU_LIMIT:
                return "waiting_cpu"
            docker("start", name)
        if name == "ghostphone-cloud-4c04e0eed77348b3b6847f0eefcaf8ba":
            guard = Path(__file__).with_name("lab-rtc") / "guard.sh"
            def protected():
                result = subprocess.run(["bash", str(guard), "status"], capture_output=True,
                                        text=True, timeout=6)
                return result.returncode == 0 and "policy drop" in result.stdout
            try:
                if not protected():
                    subprocess.run(["bash", str(guard), "lock"], check=True, timeout=8)
                if not protected():
                    raise RuntimeError("Laboratório sem isolamento")
            except Exception:
                docker("stop", name)
                raise
        touch_activity(name)
        return "running"


def touch_activity(name):
    LEASE_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
    (LEASE_DIR / name).touch()


def reap(name, idle_seconds=IDLE_SECONDS):
    with open(LOCK_FILE, "a", encoding="utf-8") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        instance = inspect(name)
        if not instance or not instance["State"]["Running"]:
            return "stopped"
        lease = LEASE_DIR / name
        if not lease.exists():
            touch_activity(name)
        if time.time() - lease.stat().st_mtime < idle_seconds:
            return "active"
        # Legacy web scrcpy stays in LISTEN forever; count only ESTABLISHED clients on :8886.
        pid = instance["State"].get("Pid")
        if isinstance(pid, int) and pid > 0:
            clients = subprocess.run(
                ["nsenter", "-t", str(pid), "-n", "ss", "-Htn", "sport", "=", ":8886", "state", "established"],
                capture_output=True, text=True, timeout=5
            )
            if clients.returncode == 0 and clients.stdout.strip():
                touch_activity(name)
                return "viewing"
        docker("stop", name)
        return "stopped"


def postgres_timestamp(value):
    # PostgreSQL may omit trailing zeroes. Python 3.10 expects 3 or 6 fractional digits.
    normalized = re.sub(r"\.(\d{1,6})(?=[+-])", lambda m: "." + m[1].ljust(6, "0"),
                        value.replace("Z", "+00:00"))
    return datetime.fromisoformat(normalized)


def service_wake_queue(node):
    rows = supabase("ghostphone_cloud_personas?" + urlencode({
        "node_id": "eq." + node, "power": "neq.off",
        "select": "id,power,viewer_until,wake_requested_at", "order": "wake_requested_at.asc",
    }), method="GET")
    for row in rows:
        persona = str(UUID(row["id"]))
        name = phone_name(persona)
        query = f"ghostphone_cloud_personas?id=eq.{persona}"
        if row["power"] == "running":
            if row["viewer_until"]:
                deadline = postgres_timestamp(row["viewer_until"])
                if deadline > datetime.now(timezone.utc):
                    touch_activity(name)
                    continue
            if reap(name) == "stopped":
                supabase(query, {"power": "off", "wake_requested_at": None, "viewer_until": None}, method="PATCH")
        else:
            requested = postgres_timestamp(row["wake_requested_at"])
            if (datetime.now(timezone.utc) - requested).total_seconds() > 600:
                instance = inspect(name)
                if instance and instance["State"]["Running"]:
                    docker("stop", name)
                supabase(query, {"power": "off", "wake_requested_at": None}, method="PATCH")
            elif start(name) == "running":
                result = subprocess.run(["docker", "exec", name, "/system/bin/getprop", "sys.boot_completed"],
                                        capture_output=True, text=True, timeout=8)
                power = "starting"
                if result.returncode == 0 and result.stdout.strip() == "1":
                    try:
                        initialize_home(name)
                    except (subprocess.SubprocessError, OSError):
                        print("Initial Home unavailable", flush=True)
                    sync_social_apps(name)
                    power = "running"
                if power != row["power"]:
                    supabase(query, {"power": power}, method="PATCH")



def worker_token():
    global _token, _token_until
    with _token_lock:
        if _token is not None and time.monotonic() < _token_until:
            return _token
        base = os.environ["SUPABASE_URL"].rstrip("/")
        key = os.environ["SUPABASE_ANON_KEY"]
        credentials = {"email": os.environ["GHOSTPHONE_WORKER_EMAIL"], "password": os.environ["GHOSTPHONE_WORKER_PASSWORD"]}
        request = Request(base + "/auth/v1/token?grant_type=password", json.dumps(credentials).encode(),
                          {"apikey": key, "Content-Type": "application/json"}, method="POST")
        with urlopen(request, timeout=15) as response:
            result = json.load(response)
        _token = result["access_token"]
        _token_until = time.monotonic() + max(0, result["expires_in"] - 90)
        return _token


def supabase(path, payload=None, method="POST", prefer=None):
    key = os.environ["SUPABASE_ANON_KEY"]
    url = os.environ["SUPABASE_URL"].rstrip("/") + "/rest/v1/" + path
    request = Request(url, json.dumps(payload).encode() if payload is not None else None, headers={
        "apikey": key, "Authorization": "Bearer " + worker_token(), "Content-Type": "application/json",
        **({"Prefer": prefer} if prefer else {})
    }, method=method)
    with urlopen(request, timeout=20) as response:
        return json.loads(response.read() or "null")


def report_capacity():
    names = docker("ps", "--format", "{{.Names}}").splitlines()
    return supabase("rpc/report_ghostphone_node_capacity", {
        "managed": sum(name.startswith("ghostphone-cloud-") for name in names),
        "legacy": sum(name.startswith("ghostdroid_") for name in names),
        "slots": max(1, int(os.getenv("GHOSTPHONE_ACTIVE_SLOTS", "1"))),
    })


def open_agent_media(row):
    name = phone_name(row["device"])
    media = row["media"]
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,140}\.(jpg|jpeg|png|mp4)", media):
        raise ValueError("invalid_media")
    kind = "video" if media.endswith(".mp4") else "images"
    base = f"content://media/external/{kind}/media"
    endpoint = docker("port", name, "5555/tcp")
    if not re.fullmatch(r"127[.]0[.]0[.]1:[0-9]+", endpoint) or endpoint.endswith(":5555"):
        raise ValueError("invalid_endpoint")
    subprocess.run(["adb", "connect", endpoint], capture_output=True, check=True, timeout=8)
    def shell(*args):
        if docker("port", name, "5555/tcp") != endpoint:
            raise ValueError("device_changed")
        return subprocess.run(["adb", "-s", endpoint, "shell", shlex.join(args)],
                              capture_output=True, text=True, check=True, timeout=15).stdout
    result = shell("content", "query", "--uri", base, "--projection", "_id",
                   "--where", f"_data='/storage/emulated/0/DCIM/Camera/{media}'")
    ids = re.findall(r"_id=(\d+)", result)
    if len(ids) != 1:
        raise ValueError("media_missing")
    opened = shell("am", "start", "-W", "-a", "android.intent.action.VIEW", "-p", "com.android.gallery3d",
                    "-d", base + "/" + ids[0], "-t", "video/mp4" if kind == "video" else "image/*")
    return "Status: ok" in opened and "com.android.gallery3d/" in opened


def agent_preview_once():
    for row in supabase("rpc/ghostagent_take_preview", {}):
        opened = False
        try:
            opened = open_agent_media(row)
        finally:
            supabase("rpc/ghostagent_end_preview", {"ticket": row["ticket"], "opened": opened})


def work_once():
    node = os.environ["GHOSTPHONE_NODE_ID"]
    claimed = supabase("rpc/claim_ghostphone_cloud_persona", {"worker_node": node})
    if claimed:
        row = claimed[0]
        status = "stopped"
        try:
            provision(row["id"])
        except (OSError, RuntimeError, subprocess.SubprocessError, ValueError) as error:
            print(f"Provisionamento {row['id']}: {type(error).__name__}", flush=True)
            status = "failed"
        supabase(f"ghostphone_cloud_personas?id=eq.{UUID(row['id'])}&status=eq.provisioning",
                 {"status": status, "claimed_until": None}, method="PATCH")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["worker", "provision", "start", "stop", "reap"])
    parser.add_argument("persona", nargs="?")
    args = parser.parse_args()
    if args.action == "worker":
        next_report = 0
        while True:
            if time.monotonic() >= next_report:
                try:
                    report_capacity()
                except (OSError, ValueError, subprocess.SubprocessError) as error:
                    print(f"Telemetria indisponível: {type(error).__name__}", flush=True)
                next_report = time.monotonic() + 30
            try:
                work_once()
                service_wake_queue(os.environ["GHOSTPHONE_NODE_ID"])
                if os.getenv("GHOSTAGENT_PREVIEW_ENABLED") == "1":
                    agent_preview_once()
            except (OSError, KeyError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
                print(f"Fila indisponível: {type(error).__name__}", flush=True)
            time.sleep(5)
    else:
        if not args.persona:
            parser.error("informe o UUID da persona")
        name = phone_name(args.persona)
        if args.action == "provision":
            print(provision(args.persona))
        elif args.action == "start":
            print(start(name))
        elif args.action == "reap":
            print(reap(name))
        else:
            print(docker("stop", name))
