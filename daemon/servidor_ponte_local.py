#!/usr/bin/env python3
"""
🛡️ GHOSTLENS LOCAL BRIDGE DAEMON 2.0 (GHOSTSTEALTH NATIVE API)
Permite controle completo dos perfis antidetect isolados pelo ghostlens_studio.html
ou via chamadas REST padronizadas (/api/env/list, /api/env/start, /api/env/stop).
"""
import os
import sys
import json
import hmac
import hashlib
import signal
import tempfile
import urllib.parse
import urllib.request
import subprocess
from http.server import HTTPServer, BaseHTTPRequestHandler

# Garante que sys.stdout e sys.stderr nunca sejam None (crítico para pythonw no Windows)
class _SafeStream:
    def __init__(self, fallback_file=None):
        self.file = None
        if fallback_file:
            try:
                os.makedirs(os.path.dirname(fallback_file), exist_ok=True)
                self.file = open(fallback_file, "a", encoding="utf-8", buffering=1)
            except Exception:
                pass
    def write(self, s):
        if self.file:
            try:
                self.file.write(s)
            except Exception:
                pass
    def flush(self):
        if self.file:
            try:
                self.file.flush()
            except Exception:
                pass
    def isatty(self):
        return False

log_dir = os.path.expanduser("~/.ghostphone")
if sys.stdout is None:
    sys.stdout = _SafeStream(os.path.join(log_dir, "ghostlens_server.log"))
if sys.stderr is None:
    sys.stderr = _SafeStream(os.path.join(log_dir, "ghostlens_server_err.log"))

PORT = 4444
ALLOWED_ORIGINS = {
    "http://127.0.0.1:4444",
    "http://localhost:4444",
    "https://ghostlens.cloud",
    "https://www.ghostlens.cloud",
    "https://ghostlens.com.br",
    "https://www.ghostlens.com.br",
}

# SHA-256 do scrcpy-win64-v3.1.zip oficial (GitHub Releases)
SCRCPY_ZIP_SHA256 = "0c05ea395d95cfe36bee974eeb435a3db87ea5594ff738370d5dc3068a9538ca"
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
EROS_DIR = os.path.dirname(BASE_DIR)
PERFIS_DIR = os.path.join(EROS_DIR, "perfis_antidetect")

os.makedirs(PERFIS_DIR, exist_ok=True)

ADMIN_TOKEN_FILE = os.path.expanduser("~/.ghostphone/admin_token")

# Valores públicos do projeto Supabase (anon key é pública por design).
SUPABASE_URL = "https://mbelyevitfksmknlyhgr.supabase.co"
SUPABASE_ANON_KEY = "sb_publishable_MePEjLaShnmXt8xwafSxew_iXNXhfi1"


def resolve_project_script(name):
    """Localiza scripts auxiliares sem assumir que estão na mesma pasta."""
    parent = os.path.dirname(EROS_DIR)
    candidates = [
        os.path.join(BASE_DIR, name),
        os.path.join(BASE_DIR, "daemon", name),
        os.path.join(EROS_DIR, name),
        os.path.join(parent, "ErosChat", "ferramentas", name),
    ]
    for candidate in candidates:
        if os.path.isfile(candidate):
            return candidate
    return None


def tmp_path(suffix):
    """Arquivo temporário único por requisição (evita colisão em /tmp)."""
    fd, path = tempfile.mkstemp(prefix="ghost_", suffix=suffix)
    os.close(fd)
    return path

import time
import base64
import shutil
import mimetypes
import io
import threading

try:
    import PIL.Image
    HAS_PIL = True
except ImportError:
    HAS_PIL = False

try:
    from ghostphone_auth_guard import auth_guard, get_admin_token, SSL_CONTEXT
except ImportError:
    for candidate in [BASE_DIR, os.path.join(BASE_DIR, "daemon"), os.path.dirname(BASE_DIR), os.getcwd()]:
        if candidate not in sys.path:
            sys.path.insert(0, candidate)
    from ghostphone_auth_guard import auth_guard, get_admin_token, SSL_CONTEXT

import platform

IS_WINDOWS = platform.system() == 'Windows'
# Evita janelas de console piscando a cada chamada de adb/ffmpeg no Windows.
NO_WINDOW = 0x08000000 if IS_WINDOWS else 0
CREATE_NEW_CONSOLE = 0x00000010 if IS_WINDOWS else 0

# Controle de boot/setup do motor Android (evita várias janelas/cmd em loop).
BOOT_LOCK = threading.Lock()
SETUP_LOCK = threading.Lock()
SETUP_PROC = None
SETUP_LAST_ATTEMPT = 0.0
LAST_BOOT_ERROR = None
ANDROID_EMULATOR_LOG = os.path.expanduser("~/.ghostphone/logs/android_emulator.log")

# Store de apps dentro do Android (APK oficial do F-Droid).
AURORA_STORE_URL = "https://f-droid.org/repo/com.aurora.store_76.apk"
AURORA_STORE_SHA256 = "fd9c75d90d0f4a7c132b9b4a5a2cf1992a45e03b8d8ff988b7dcfbc0db2c4d11"
AURORA_STORE_PACKAGE = "com.aurora.store"
STORE_APP_PACKAGES = {
    "aurora": "com.aurora.store",
    "instagram": "com.instagram.android",
    "tiktok": "com.zhiliaoapp.musically",
}
STORE_INSTALL_LOCK = threading.Lock()


def local_interpolation_allowed():
    """60 FPS local incluído nos planos Pro, Agency e Master."""
    try:
        data = auth_guard.license_data or {}
        code = str(data.get("code") or "").upper()
        plan = str(data.get("plan") or "").upper()
        max_devices = int(data.get("max_devices") or 0)
        if code in ("PRO", "AGENCY", "MASTER"):
            return True
        if any(tag in plan for tag in ("PRO", "AGENCY", "MASTER", "ILIMITADO")):
            return True
        return max_devices >= 3
    except Exception:
        return False

def get_bin_search_dirs():
    dirs = []
    if BASE_DIR:
        dirs.append(os.path.join(BASE_DIR, "bin"))
    if EROS_DIR and EROS_DIR != BASE_DIR:
        dirs.append(os.path.join(EROS_DIR, "bin"))
    return dirs

def ensure_windows_scrcpy():
    """Baixa e descompacta automaticamente o pacote do scrcpy (que já inclui adb.exe) caso falte no Windows."""
    if not IS_WINDOWS:
        return
    ext = ".exe"
    for d in get_bin_search_dirs():
        if os.path.exists(os.path.join(d, "scrcpy" + ext)) and os.path.exists(os.path.join(d, "adb" + ext)):
            return

    target_bin_dir = os.path.join(EROS_DIR, "bin") if os.path.exists(os.path.join(EROS_DIR, "bin")) else os.path.join(BASE_DIR, "bin")
    os.makedirs(target_bin_dir, exist_ok=True)
    zip_dest = os.path.join(BASE_DIR, "scrcpy-temp.zip")
    url = "https://github.com/Genymobile/scrcpy/releases/download/v3.1/scrcpy-win64-v3.1.zip"
    print("\n" + "="*60)
    print("⚡ BAIXANDO DRIVERS DE CELULAR E SCRCPY AUTOMATICAMENTE...")
    print("Isso acontece apenas na primeira inicialização (~12 MB). Aguarde...")
    print("="*60)
    try:
        import zipfile
        req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
        with urllib.request.urlopen(req, timeout=30) as resp, open(zip_dest, 'wb') as out_f:
            shutil.copyfileobj(resp, out_f)

        digest = hashlib.sha256()
        with open(zip_dest, 'rb') as check_f:
            for chunk in iter(lambda: check_f.read(1024 * 1024), b''):
                digest.update(chunk)
        if digest.hexdigest().lower() != SCRCPY_ZIP_SHA256:
            os.remove(zip_dest)
            print("⚠️ Checksum inválido do scrcpy — download descartado por segurança.")
            return

        with zipfile.ZipFile(zip_dest, 'r') as zf:
            for member in zf.infolist():
                filename = os.path.basename(member.filename)
                if not filename:
                    continue
                target_path = os.path.join(target_bin_dir, filename)
                with zf.open(member) as source, open(target_path, "wb") as target:
                    shutil.copyfileobj(source, target)
        
        if os.path.exists(zip_dest):
            os.remove(zip_dest)
        print("✓ Drivers Scrcpy e ADB instalados com sucesso na pasta bin!\n")
    except Exception as e:
        print(f"⚠️ Falha no download automático do Scrcpy: {e}")

def find_binary(bin_name):
    """Localiza binários no PATH local ou nos diretórios padrões do Windows e macOS."""
    ext = ".exe" if IS_WINDOWS else ""
    for d in get_bin_search_dirs():
        local_bin = os.path.join(d, bin_name + ext)
        if os.path.exists(local_bin):
            return local_bin

    # Se estiver no Windows e faltar scrcpy ou adb, tenta baixar automaticamente
    if IS_WINDOWS and bin_name in ["scrcpy", "adb"]:
        ensure_windows_scrcpy()
        for d in get_bin_search_dirs():
            local_bin = os.path.join(d, bin_name + ext)
            if os.path.exists(local_bin):
                return local_bin

    # Caminho no PATH do sistema
    which_res = shutil.which(bin_name + ext) or shutil.which(bin_name)
    if which_res:
        return which_res

    # Caminhos padrões Windows
    if IS_WINDOWS:
        win_candidates = [
            os.path.join(os.environ.get("ProgramFiles", "C:\\Program Files"), bin_name, bin_name + ".exe"),
            os.path.join(os.environ.get("LOCALAPPDATA", "C:\\"), "Android", "Sdk", "platform-tools", bin_name + ".exe"),
            os.path.join("C:\\tools", bin_name, bin_name + ".exe"),
            os.path.join(BASE_DIR, bin_name + ".exe"),
            os.path.join(EROS_DIR, bin_name + ".exe")
        ]
        for c in win_candidates:
            if os.path.exists(c):
                return c
        return os.path.join(get_bin_search_dirs()[0], bin_name + ext) if get_bin_search_dirs() else (bin_name + ".exe")

    # Caminhos padrões macOS
    mac_candidates = [
        f"/opt/homebrew/bin/{bin_name}",
        f"/usr/local/bin/{bin_name}",
        f"/usr/bin/{bin_name}"
    ]
    for c in mac_candidates:
        if os.path.exists(c):
            return c
    return bin_name

ADB_BIN = find_binary("adb")

def get_scrcpy_bin():
    return find_binary("scrcpy")

def is_scrcpy_running():
    try:
        if IS_WINDOWS:
            out = subprocess.run(["tasklist", "/FI", "IMAGENAME eq scrcpy.exe", "/NH"], capture_output=True, text=True, timeout=3, creationflags=NO_WINDOW).stdout
            return "scrcpy.exe" in out.lower()
        else:
            pids = subprocess.run(['pgrep', '-f', 'scrcpy'], capture_output=True, timeout=3).stdout.decode().split()
            return len(pids) > 0
    except Exception:
        return False

def get_connected_device_serial():
    """Detecta o primeiro dispositivo Android conectado (físico ou emulador) via ADB."""
    try:
        out = subprocess.run([ADB_BIN, 'devices'], capture_output=True, text=True, timeout=4, creationflags=NO_WINDOW).stdout
        for line in out.splitlines()[1:]:
            parts = line.strip().split()
            if len(parts) >= 2 and parts[1] == 'device':
                return parts[0]
    except Exception:
        pass
    return None

def find_emulator_bin():
    ext = ".exe" if IS_WINDOWS else ""
    for d in get_bin_search_dirs():
        local_bin = os.path.join(d, "android-sdk", "emulator", "emulator" + ext)
        if os.path.exists(local_bin):
            return local_bin
        c_bin = os.path.join(d, "emulator" + ext)
        if os.path.exists(c_bin):
            return c_bin
    
    # Checa variáveis de ambiente
    for env_var in ["ANDROID_HOME", "ANDROID_SDK_ROOT"]:
        sdk = os.environ.get(env_var)
        if sdk:
            c = os.path.join(sdk, "emulator", "emulator" + ext)
            if os.path.exists(c):
                return c

    # Checa caminhos padrões Windows
    if IS_WINDOWS:
        candidates = [
            os.path.join(os.environ.get("LOCALAPPDATA", "C:\\"), "Android", "Sdk", "emulator", "emulator.exe"),
            os.path.join(os.environ.get("ProgramFiles", "C:\\Program Files"), "Android", "emulator", "emulator.exe"),
            os.path.join(BASE_DIR, "bin", "emulator.exe"),
            os.path.join(EROS_DIR, "bin", "emulator.exe")
        ]
        for c in candidates:
            if os.path.exists(c):
                return c
    else:
        # macOS
        candidates = [
            "/opt/homebrew/share/android-commandlinetools/emulator/emulator",
            os.path.expanduser("~/Library/Android/sdk/emulator/emulator")
        ]
        for c in candidates:
            if os.path.exists(c):
                return c

    return shutil.which("emulator" + ext) or ("emulator" + ext)

def read_log_tail(path, max_bytes=5000):
    try:
        with open(path, "rb") as f:
            f.seek(0, os.SEEK_END)
            size = f.tell()
            f.seek(max(0, size - max_bytes))
            return f.read().decode("utf-8", errors="ignore").strip()
    except Exception:
        return ""


def get_total_ram_gb():
    try:
        if IS_WINDOWS:
            import ctypes
            class MEMORYSTATUSEX(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]
            stat = MEMORYSTATUSEX()
            stat.dwLength = ctypes.sizeof(stat)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
                return round(stat.ullTotalPhys / (1024 ** 3), 1)
        else:
            pages = os.sysconf("SC_PHYS_PAGES")
            page_size = os.sysconf("SC_PAGE_SIZE")
            return round(pages * page_size / (1024 ** 3), 1)
    except Exception:
        pass
    return None


def get_disk_free_gb():
    try:
        return round(shutil.disk_usage(os.path.expanduser("~")).free / (1024 ** 3), 1)
    except Exception:
        return None


def get_hypervisor_present():
    if not IS_WINDOWS:
        return None
    try:
        res = subprocess.run(
            ["powershell", "-NoProfile", "-Command", "(Get-CimInstance Win32_ComputerSystem).HypervisorPresent"],
            capture_output=True, text=True, timeout=8, creationflags=NO_WINDOW
        )
        out = (res.stdout or "").strip().lower()
        if "true" in out:
            return True
        if "false" in out:
            return False
    except Exception:
        pass
    return None


def get_running_emulators():
    if not IS_WINDOWS:
        return []
    try:
        out = subprocess.run(
            ["tasklist", "/FO", "CSV", "/NH"],
            capture_output=True, text=True, timeout=6, creationflags=NO_WINDOW
        ).stdout or ""
        names = {
            "HD-Player.exe": "BlueStacks",
            "BlueStacks.exe": "BlueStacks",
            "dnplayer.exe": "LDPlayer",
            "LdVBoxHeadless.exe": "LDPlayer",
            "MEmu.exe": "MEmu",
            "Nox.exe": "NoxPlayer",
            "NoxVMHandle.exe": "NoxPlayer",
        }
        found = []
        lower = out.lower()
        for exe, label in names.items():
            if exe.lower() in lower and label not in found:
                found.append(label)
        return found
    except Exception:
        return []


def build_compatibility_report():
    machine = platform.machine().lower()
    is_windows = platform.system() == "Windows"
    is_mac = platform.system() == "Darwin"
    host_arch = "x64" if machine in ("amd64", "x86_64") else ("arm64" if machine in ("arm64", "aarch64") else machine)

    emu_bin = find_emulator_bin()
    emu_exists = bool(emu_bin and os.path.exists(emu_bin))
    avd_config = os.path.expanduser("~/.android/avd/ghostphone_musa.avd/config.ini")
    avd_exists = os.path.exists(avd_config)
    avd_values = {}
    try:
        with open(avd_config, "r", encoding="utf-8", errors="ignore") as f:
            for line in f:
                if "=" in line and not line.strip().startswith("#"):
                    k, v = line.split("=", 1)
                    if k.strip() in ("hw.cpu.arch", "abi.type", "image.sysdir.1", "hw.mainKeys", "hw.ramSize", "hw.gpu.mode"):
                        avd_values[k.strip()] = v.strip()
    except Exception:
        pass

    image_x86 = False
    image_arm64 = False
    platform_tools = False
    for d in get_bin_search_dirs():
        root = os.path.join(d, "android-sdk", "system-images", "android-30", "default")
        image_x86 = image_x86 or os.path.isdir(os.path.join(root, "x86_64"))
        image_arm64 = image_arm64 or os.path.isdir(os.path.join(root, "arm64-v8a"))
        platform_tools = platform_tools or os.path.isdir(os.path.join(d, "android-sdk", "platform-tools"))

    virtualization = check_virtualization_windows() if is_windows else None
    hypervisor = get_hypervisor_present() if is_windows else None
    ram = get_total_ram_gb()
    disk = get_disk_free_gb()
    running_emulators = get_running_emulators()
    adb_devices = run_adb(["devices"])

    arch_ok = (host_arch == "x64") if is_windows else True
    os_ok = True
    if is_windows:
        os_ok = platform.release() in ("10", "11") or platform.version().startswith("10.")
    elif is_mac:
        os_ok = True
    else:
        os_ok = False

    sdk_ok = emu_exists and avd_exists
    if is_windows:
        sdk_ok = sdk_ok and image_x86 and platform_tools
    avd_arch_ok = not is_windows or str(avd_values.get("hw.cpu.arch", "")).lower() == "x86_64"
    virt_ok = (virtualization is not False) if is_windows else True
    hypervisor_ok = (hypervisor is not False) if is_windows else True
    ram_ok = ram is None or ram >= 8
    disk_ok = disk is None or disk >= 10

    checks = [
        {
            "key": "arch",
            "label": "Processador / arquitetura",
            "status": "ok" if arch_ok else "fail",
            "detail": f"{platform.machine()} ({host_arch})",
            "action": "" if arch_ok else "Windows ARM64 não é compatível com o Android x86_64. Use um PC x64."
        },
        {
            "key": "os",
            "label": "Sistema operacional",
            "status": "ok" if os_ok else "warn",
            "detail": f"{platform.system()} {platform.release()} {platform.version()}".strip(),
            "action": "" if os_ok else "Use Windows 10/11 64-bit."
        },
        {
            "key": "virtualization",
            "label": "Virtualização (VT-x/AMD-V)",
            "status": ("ok" if virtualization is True else ("fail" if virtualization is False else "warn")) if is_windows else "ok",
            "detail": "Habilitada" if virtualization is True else ("Desativada na BIOS" if virtualization is False else ("Não foi possível verificar" if is_windows else "Mac usa Hypervisor.framework")),
            "action": "" if virt_ok else "Reinicie, entre na BIOS/UEFI e ative Intel VT-x ou AMD-V/SVM Mode."
        },
        {
            "key": "hypervisor",
            "label": "Hipervisor do Windows",
            "status": ("ok" if hypervisor is True else ("warn" if hypervisor is False else "warn")) if is_windows else "ok",
            "detail": "Ativo" if hypervisor is True else ("Não detectado" if hypervisor is False else ("Não foi possível verificar" if is_windows else "N/A no Mac")),
            "action": "" if hypervisor_ok else "Ative 'Plataforma do Hipervisor do Windows' em Recursos do Windows e reinicie."
        },
        {
            "key": "sdk",
            "label": "Motor Android (SDK/AVD)",
            "status": "ok" if sdk_ok else "fail",
            "detail": f"emulador={'ok' if emu_exists else 'falta'}, imagem={'ok' if (image_x86 or (is_mac and image_arm64)) else 'falta'}, platform-tools={'ok' if (platform_tools or not is_windows) else 'falta'}, AVD={'ok' if avd_exists else 'falta'}",
            "action": "" if sdk_ok else "Instale a 3.5.3+ e rode 'Configurar Motor Android'."
        },
        {
            "key": "avd_arch",
            "label": "Arquitetura da AVD",
            "status": "ok" if avd_arch_ok else "fail",
            "detail": str(avd_values.get("hw.cpu.arch") or "desconhecida"),
            "action": "" if avd_arch_ok else "Instale a 3.5.3+; o daemon repara a AVD para x86_64."
        },
        {
            "key": "ram",
            "label": "Memória RAM",
            "status": "ok" if ram_ok else ("warn" if ram and ram >= 4 else "fail"),
            "detail": f"{ram} GB" if ram is not None else "não detectada",
            "action": "" if ram_ok else "Recomendado 8 GB ou mais. Feche outros programas pesados."
        },
        {
            "key": "disk",
            "label": "Espaço em disco",
            "status": "ok" if disk_ok else ("warn" if disk and disk >= 5 else "fail"),
            "detail": f"{disk} GB livres" if disk is not None else "não detectado",
            "action": "" if disk_ok else "Libere pelo menos 10 GB."
        },
        {
            "key": "emulators",
            "label": "Outros emuladores abertos",
            "status": "ok" if not running_emulators else "warn",
            "detail": ", ".join(running_emulators) if running_emulators else "nenhum",
            "action": "" if not running_emulators else "Feche BlueStacks/LDPlayer/MEmu/Nox antes de abrir o GhostPhone."
        }
    ]

    recommendation = "ready"
    if not arch_ok:
        recommendation = "windows_arm"
    elif virtualization is False:
        recommendation = "enable_virtualization"
    elif hypervisor is False:
        recommendation = "enable_hypervisor"
    elif not sdk_ok or not avd_arch_ok:
        recommendation = "run_setup"
    elif not ram_ok or not disk_ok:
        recommendation = "low_resources"
    elif running_emulators:
        recommendation = "close_emulators"

    ready = recommendation == "ready"
    return {
        "code": 0,
        "platform": platform.system(),
        "host_arch": host_arch,
        "machine": platform.machine(),
        "os": f"{platform.system()} {platform.release()}",
        "emulator_exists": emu_exists,
        "avd_exists": avd_exists,
        "avd_values": avd_values,
        "image_x86_64_exists": image_x86,
        "image_arm64_exists": image_arm64,
        "platform_tools_exists": platform_tools,
        "virtualization_enabled": virtualization,
        "hypervisor_present": hypervisor,
        "ram_gb": ram,
        "disk_free_gb": disk,
        "running_emulators": running_emulators,
        "adb_devices": adb_devices,
        "checks": checks,
        "ready": ready,
        "recommendation": recommendation,
        "tutorial_url": "https://www.ghostlens.cloud/tutorial-android",
        "download_url": "https://www.ghostlens.cloud/download"
    }


def check_virtualization_windows():
    """Retorna True/False/None para virtualização habilitada na BIOS (Windows)."""
    if not IS_WINDOWS:
        return None
    try:
        res = subprocess.run(
            ["powershell", "-NoProfile", "-Command", "(Get-CimInstance Win32_Processor).VirtualizationFirmwareEnabled"],
            capture_output=True, text=True, timeout=8, creationflags=NO_WINDOW
        )
        out = (res.stdout or "").strip().lower()
        if "true" in out:
            return True
        if "false" in out:
            return False
    except Exception:
        pass
    return None


def ensure_platform_tools():
    """Garante platform-tools no SDK; o emulador invalida o SDK sem essa pasta."""
    for d in get_bin_search_dirs():
        sdk = os.path.join(d, "android-sdk")
        if not os.path.isdir(sdk):
            continue
        pt = os.path.join(sdk, "platform-tools")
        try:
            if os.path.isdir(pt) and any(os.scandir(pt)):
                return True
            os.makedirs(pt, exist_ok=True)
            adb_dir = os.path.dirname(ADB_BIN) if ADB_BIN else ""
            copied = False
            for name in ("adb.exe", "adb", "AdbWinApi.dll", "AdbWinUsbApi.dll"):
                src = os.path.join(adb_dir, name)
                if os.path.exists(src):
                    shutil.copy2(src, os.path.join(pt, name))
                    copied = True
            if copied:
                print(f"🧩 platform-tools criado em {pt}")
                return True
        except Exception as e:
            print(f"⚠️ Falha ao preparar platform-tools: {e}")
    return False


def ensure_avd_config(avd_name="ghostphone_musa"):
    """Repara config.ini de AVDs criadas pelo setup antigo (arch/image ausentes)."""
    config_path = os.path.expanduser(f"~/.android/avd/{avd_name}.avd/config.ini")
    if not os.path.exists(config_path):
        return False
    try:
        with open(config_path, "r", encoding="utf-8", errors="ignore") as f:
            lines = f.read().splitlines()
    except Exception:
        return False

    data = {}
    for line in lines:
        if "=" in line and not line.strip().startswith("#"):
            k, v = line.split("=", 1)
            data[k.strip()] = v.strip()

    changed = False
    def set_key(k, v):
        nonlocal changed
        if data.get(k) != v:
            data[k] = v
            changed = True

    set_key("hw.mainKeys", "no")
    set_key("qemu.hw.mainkeys", "0")

    image_root = None
    for d in get_bin_search_dirs():
        cand = os.path.join(d, "android-sdk", "system-images", "android-30", "default")
        if os.path.isdir(os.path.join(cand, "x86_64")) or os.path.isdir(os.path.join(cand, "arm64-v8a")):
            image_root = cand
            break

    host_arch = platform.machine().lower()
    has_x86 = bool(image_root and os.path.isdir(os.path.join(image_root, "x86_64")))
    has_arm64 = bool(image_root and os.path.isdir(os.path.join(image_root, "arm64-v8a")))

    if IS_WINDOWS:
        # O setup do Windows instala system-images x86_64. Se o config antigo
        # estiver com arm/ausente, força x86_64 para o QEMU2 conseguir bootar.
        if host_arch not in ("arm64", "aarch64") and has_x86:
            set_key("hw.cpu.arch", "x86_64")
            set_key("abi.type", "x86_64")
            set_key("image.sysdir.1", "system-images/android-30/default/x86_64/")
    elif not data.get("hw.cpu.arch") and image_root:
        if has_arm64:
            set_key("hw.cpu.arch", "arm64")
            set_key("abi.type", "arm64-v8a")
            set_key("image.sysdir.1", "system-images/android-30/default/arm64-v8a/")
        elif has_x86:
            set_key("hw.cpu.arch", "x86_64")
            set_key("abi.type", "x86_64")
            set_key("image.sysdir.1", "system-images/android-30/default/x86_64/")

    if changed:
        new_lines = []
        seen = set()
        for line in lines:
            if "=" in line and not line.strip().startswith("#"):
                k = line.split("=", 1)[0].strip()
                if k in data:
                    new_lines.append(f"{k}={data[k]}")
                    seen.add(k)
                    continue
            new_lines.append(line)
        for k, v in data.items():
            if k not in seen:
                new_lines.append(f"{k}={v}")
        try:
            with open(config_path, "w", encoding="utf-8") as f:
                f.write("\n".join(new_lines) + "\n")
            print(f"🧩 AVD reparada: {config_path} (arch={data.get('hw.cpu.arch')}, image={data.get('image.sysdir.1')})")
        except Exception as e:
            print(f"⚠️ Falha ao reparar config da AVD: {e}")
            return False
    return True


def boot_ghostphone_emulator(avd_name="ghostphone_musa"):
    """Garante um único boot por vez e evita várias janelas/cmd em loop."""
    if not BOOT_LOCK.acquire(blocking=False):
        print("⏳ Boot do Android já está em andamento; aguardando dispositivo...")
        return get_connected_device_serial()
    try:
        return _boot_ghostphone_emulator(avd_name)
    finally:
        BOOT_LOCK.release()


def _boot_ghostphone_emulator(avd_name="ghostphone_musa"):
    """Dá o boot no GhostPhone AOSP em modo Headless (oculto em background) e aguarda ADB."""
    global LAST_BOOT_ERROR, SETUP_PROC, SETUP_LAST_ATTEMPT
    LAST_BOOT_ERROR = None
    serial = get_connected_device_serial()
    if serial:
        return serial

    emu_bin = find_emulator_bin()
    if not emu_bin or not os.path.exists(emu_bin):
        print(f"⚠️ Binário do emulador não encontrado: {emu_bin}")
        if IS_WINDOWS:
            setup_script = None
            for cand in [
                os.path.join(EROS_DIR, "daemon", "setup_ghostphone_windows.pyc"),
                os.path.join(BASE_DIR, "daemon", "setup_ghostphone_windows.pyc"),
                os.path.join(BASE_DIR, "setup_ghostphone_windows.pyc"),
                os.path.join(EROS_DIR, "setup_ghostphone_windows.pyc"),
                os.path.join(EROS_DIR, "daemon", "setup_ghostphone_windows.py"),
                os.path.join(BASE_DIR, "daemon", "setup_ghostphone_windows.py"),
                os.path.join(BASE_DIR, "setup_ghostphone_windows.py"),
                os.path.join(EROS_DIR, "setup_ghostphone_windows.py")
            ]:
                if os.path.exists(cand):
                    setup_script = cand
                    break
            
            py_bin = sys.executable or "python"
            if py_bin.lower().endswith("pythonw.exe"):
                py_console = os.path.join(os.path.dirname(py_bin), "python.exe")
                if os.path.exists(py_console):
                    py_bin = py_console
            if setup_script:
                with SETUP_LOCK:
                    now = time.time()
                    if SETUP_PROC and SETUP_PROC.poll() is None:
                        LAST_BOOT_ERROR = "A configuração do motor Android já está em execução. Aguarde a janela terminar."
                        print("⏳ Setup do Android já está rodando; não abrindo outra janela.")
                        return None
                    if now - SETUP_LAST_ATTEMPT < 300:
                        LAST_BOOT_ERROR = "A configuração do motor Android já foi iniciada há menos de 5 minutos. Aguarde terminar e tente novamente."
                        print("⏳ Setup iniciado recentemente; aguardando.")
                        return None
                    SETUP_LAST_ATTEMPT = now
                print(f"🚀 Iniciando provisionamento automático do motor Android em janela visível: {setup_script}")
                try:
                    # Uma única janela de console, mantida aberta para mostrar erro/sucesso.
                    SETUP_PROC = subprocess.Popen(
                        ['cmd', '/k', py_bin, setup_script],
                        cwd=BASE_DIR,
                        creationflags=CREATE_NEW_CONSOLE
                    )
                    LAST_BOOT_ERROR = "Configuração do motor Android iniciada. Aguarde a janela de instalação terminar e tente abrir o GhostPhone novamente."
                except Exception as e:
                    LAST_BOOT_ERROR = f"Não foi possível iniciar a configuração do motor Android: {e}"
                    print(f"Erro ao disparar setup: {e}")
            else:
                LAST_BOOT_ERROR = "Motor Android não instalado. Execute o atalho 'Configurar Motor Android' no Menu Iniciar."
                print("⚠️ Setup do Android não encontrado nesta instalação.")
        return None
        
    ensure_avd_config(avd_name)
    ensure_platform_tools()
    if IS_WINDOWS and platform.machine().lower() in ("arm64", "aarch64"):
        LAST_BOOT_ERROR = (
            "Este Windows é ARM64. O motor Android atual usa imagem x86_64 e não roda nesse processador. "
            "Use um PC Windows x64 (Intel/AMD) ou uma instalação Android ARM64 específica."
        )
        print("⚠️ Windows ARM64 detectado; emulador x86_64 não é suportado.")
        return None
    avd_config = os.path.expanduser(f"~/.android/avd/{avd_name}.avd/config.ini")
    if not os.path.exists(avd_config):
        LAST_BOOT_ERROR = (
            "A instância Android (AVD) não está configurada. "
            "Execute o atalho 'Configurar Motor Android' no Menu Iniciar, "
            f"aguarde terminar e tente novamente. Caminho esperado: {avd_config}"
        )
        print(f"⚠️ AVD não encontrada: {avd_config}")
        return None

    cmd = [
        emu_bin,
        "-avd", avd_name,
        "-no-window",
        "-no-boot-anim",
        "-no-metrics",
        "-gpu", "host"
    ]

    print(f"🚀 Iniciando GhostPhone™ Engine em segundo plano: {' '.join(cmd)}")
    creationflags = 0x08000000 if IS_WINDOWS else 0
    env = os.environ.copy()
    if IS_WINDOWS:
        for d in get_bin_search_dirs():
            jre_cand = os.path.join(d, "jre")
            if os.path.exists(jre_cand):
                env["JAVA_HOME"] = jre_cand
                env["PATH"] = f"{os.path.join(jre_cand, 'bin')};{env.get('PATH', '')}"
                break
        for d in get_bin_search_dirs():
            sdk_cand = os.path.join(d, "android-sdk")
            if os.path.exists(sdk_cand):
                env["ANDROID_HOME"] = sdk_cand
                env["ANDROID_SDK_ROOT"] = sdk_cand
                env["PATH"] = f"{os.path.join(sdk_cand, 'emulator')};{os.path.join(sdk_cand, 'cmdline-tools', 'latest', 'bin')};{env.get('PATH', '')}"
                break
    else:
        env["JAVA_HOME"] = "/opt/homebrew/opt/openjdk@17"
        env["ANDROID_HOME"] = "/opt/homebrew/share/android-commandlinetools"
        env["ANDROID_SDK_ROOT"] = "/opt/homebrew/share/android-commandlinetools"
        env["PATH"] = f"/opt/homebrew/bin:/opt/homebrew/share/android-commandlinetools/emulator:{env.get('PATH', '')}"

    try:
        os.makedirs(os.path.dirname(ANDROID_EMULATOR_LOG), exist_ok=True)
        emu_log = open(ANDROID_EMULATOR_LOG, "ab", buffering=0)
    except Exception:
        emu_log = subprocess.DEVNULL
    try:
        proc = subprocess.Popen(
            cmd,
            creationflags=creationflags,
            env=env,
            stdout=emu_log,
            stderr=subprocess.STDOUT
        )
    except Exception as e:
        LAST_BOOT_ERROR = f"Falha ao iniciar o emulador Android: {e}"
        print(f"❌ Erro ao disparar subprocesso do emulador: {e}")
        return None

    print("⏳ Aguardando Android no ADB (até 120s)...")
    serial = None
    boot_deadline = time.time() + 120
    while time.time() < boot_deadline:
        time.sleep(1)
        serial = get_connected_device_serial()
        if serial:
            break
        if proc.poll() is not None:
            tail = read_log_tail(ANDROID_EMULATOR_LOG)
            virt = check_virtualization_windows()
            hint = "A virtualização (VT-x/AMD-V) parece desativada na BIOS. " if virt is False else ""
            LAST_BOOT_ERROR = (
                f"{hint}O emulador Android fechou sozinho (código {proc.returncode}). "
                f"Log: {ANDROID_EMULATOR_LOG}\n{tail[-1200:]}"
            )
            print(f"❌ Emulador Android encerrou. {LAST_BOOT_ERROR}")
            return None

    if not serial:
        tail = read_log_tail(ANDROID_EMULATOR_LOG)
        virt = check_virtualization_windows()
        hint = "A virtualização (VT-x/AMD-V) parece desativada na BIOS. " if virt is False else ""
        LAST_BOOT_ERROR = (
            f"{hint}O Android não apareceu no ADB em 120s. "
            f"Log: {ANDROID_EMULATOR_LOG}\n{tail[-1200:]}"
        )
        print("⚠️ Timeout aguardando dispositivo Android no ADB.")
        return None

    print(f"📱 Dispositivo conectado ({serial}). Aguardando boot completo...")
    booted = False
    for _ in range(90):
        out = run_adb(['-s', serial, 'shell', 'getprop', 'sys.boot_completed'])
        if out.strip() == "1":
            booted = True
            print("✅ ANDROID BOOT COMPLETO!")
            break
        time.sleep(1)

    if not booted:
        LAST_BOOT_ERROR = (
            "O Android conectou no ADB, mas não concluiu o boot em 90s. "
            "Feche outros emuladores, aumente a RAM livre e tente novamente."
        )
        print("⚠️ Android conectado, mas boot incompleto.")
        return None

    # Injeta a identidade anti-detect da Samsung Galaxy S24 Ultra
    print("⚙️ Injetando Fingerprint Samsung Galaxy S24 Ultra...")
    run_adb(['-s', serial, 'shell', 'setprop', 'ro.product.brand', 'samsung'])
    run_adb(['-s', serial, 'shell', 'setprop', 'ro.product.manufacturer', 'samsung'])
    run_adb(['-s', serial, 'shell', 'setprop', 'ro.product.model', 'SM-S928B'])
    run_adb(['-s', serial, 'shell', 'setprop', 'ro.product.device', 'e3q'])
    run_adb(['-s', serial, 'shell', 'setprop', 'ro.build.product', 'e3q'])

    # Barra de navegação Android de 3 botões: Voltar, Início e Apps abertos.
    try:
        run_adb(['-s', serial, 'shell', 'settings', 'put', 'secure', 'navigation_mode', '0'])
        run_adb(['-s', serial, 'shell', 'cmd', 'overlay', 'enable-exclusive', '--category', 'com.android.internal.systemui.navbar.threebutton'])
        print("🧭 Navegação Android de 3 botões ativada (Voltar/Início/Recentes).")
    except Exception as nav_err:
        print(f"⚠️ Não foi possível ativar a barra de navegação de 3 botões: {nav_err}")

    # Deixa a Aurora Store pronta em segundo plano (Android recém-criado).
    try:
        threading.Thread(target=ensure_aurora_store_installed, args=(serial,), daemon=True).start()
        print("🛍️ Verificando/instalando Aurora Store em segundo plano...")
    except Exception as e:
        print(f"⚠️ Não foi possível agendar instalação da Aurora Store: {e}")

    return serial

LATEST_FRAME = None
FRAME_LOCK = threading.Lock()
FRAME_LAST_TIME = 0

# Screencap contínuo desativado: O GhostPhone opera 100% via Janela Suspensa Nativa (Scrcpy 60 FPS)
# poupando CPU e memória.
def screencap_background_worker():
    pass

def run_adb_async(args):
    """Executa comandos ADB em segundo plano sem travar o servidor HTTP."""
    try:
        creationflags = 0x08000000 if IS_WINDOWS else 0 # CREATE_NO_WINDOW
        subprocess.Popen([ADB_BIN] + args, creationflags=creationflags)
    except Exception:
        pass

def get_fast_screencap():
    global LATEST_FRAME, FRAME_LAST_TIME
    with FRAME_LOCK:
        if LATEST_FRAME and (time.time() - FRAME_LAST_TIME) < 15:
            return LATEST_FRAME
    # Sem frame recente: faz captura síncrona (máx. 1 a cada 15s por cache)
    try:
        res = subprocess.run([ADB_BIN, 'exec-out', 'screencap', '-p'], capture_output=True, timeout=3, creationflags=NO_WINDOW)
        if res.returncode == 0 and res.stdout:
            if HAS_PIL:
                im = PIL.Image.open(io.BytesIO(res.stdout)).convert('RGB')
                im = im.resize((540, 1200), PIL.Image.Resampling.BILINEAR)
                buf = io.BytesIO()
                im.save(buf, format='JPEG', quality=75)
                data = buf.getvalue()
            else:
                data = res.stdout # retorna o PNG original direto
            with FRAME_LOCK:
                LATEST_FRAME = data
                FRAME_LAST_TIME = time.time()
            return data
    except Exception:
        pass
    return LATEST_FRAME

def run_adb(args):
    try:
        res = subprocess.run([ADB_BIN] + args, capture_output=True, text=True, timeout=10, creationflags=NO_WINDOW)
        return res.stdout.strip()
    except Exception:
        return ""


def package_installed(package_name, serial=None):
    serial = serial or get_connected_device_serial()
    if not serial:
        return False
    out = run_adb(['-s', serial, 'shell', 'pm', 'list', 'packages', package_name])
    return f"package:{package_name}" in (out or "")


def install_apk_file(apk_path, serial=None):
    serial = serial or get_connected_device_serial()
    if not serial:
        return {"success": False, "error": "no_device", "message": "Abra o GhostPhone primeiro para instalar apps."}
    try:
        res = subprocess.run(
            [ADB_BIN, '-s', serial, 'install', '-r', apk_path],
            capture_output=True, text=True, timeout=300, creationflags=NO_WINDOW
        )
        output = ((res.stdout or "") + "\n" + (res.stderr or "")).strip()
        ok = res.returncode == 0 and "Success" in output
        return {"success": ok, "error": None if ok else "install_failed", "message": output[-1200:] or "Falha ao instalar APK."}
    except Exception as e:
        return {"success": False, "error": "install_failed", "message": str(e)}


def ensure_aurora_store_installed(serial=None):
    """Baixa o APK oficial do Aurora Store no F-Droid e instala no Android."""
    with STORE_INSTALL_LOCK:
        serial = serial or get_connected_device_serial()
        if not serial:
            return False, "Abra o GhostPhone primeiro para instalar a Aurora Store."
        if package_installed(AURORA_STORE_PACKAGE, serial):
            return True, "Aurora Store já está instalada."
        temp_apk = tmp_path(".apk")
        try:
            req = urllib.request.Request(
                AURORA_STORE_URL,
                headers={"User-Agent": "GhostLens-Store/1.0"}
            )
            with urllib.request.urlopen(req, timeout=120, context=SSL_CONTEXT) as response:
                with open(temp_apk, "wb") as out:
                    shutil.copyfileobj(response, out)
            digest = hashlib.sha256()
            with open(temp_apk, "rb") as f:
                for chunk in iter(lambda: f.read(1024 * 1024), b""):
                    digest.update(chunk)
            if digest.hexdigest().lower() != AURORA_STORE_SHA256.lower():
                return False, "Checksum do Aurora Store não confere. Tente novamente."
            result = install_apk_file(temp_apk, serial)
            return bool(result.get("success")), result.get("message") or "Aurora Store instalada."
        except Exception as e:
            return False, f"Falha ao baixar/instalar Aurora Store: {e}"
        finally:
            try:
                if os.path.exists(temp_apk):
                    os.remove(temp_apk)
            except Exception:
                pass


def is_pid_running(pid):
    if not pid:
        return False
    try:
        os.kill(int(pid), 0)
        return True
    except (OSError, ValueError):
        return False

def get_profile_status(profile_name):
    pid_file = os.path.join(PERFIS_DIR, profile_name, "chrome.pid")
    if os.path.exists(pid_file):
        try:
            with open(pid_file, "r") as f:
                pid = int(f.read().strip())
            if is_pid_running(pid):
                return "Active", pid
        except Exception:
            pass
    return "Stopped", None

def list_profiles():
    profiles = []
    if os.path.exists(PERFIS_DIR):
        for name in sorted(os.listdir(PERFIS_DIR)):
            p_dir = os.path.join(PERFIS_DIR, name)
            if os.path.isdir(p_dir) and not name.startswith('.'):
                status, pid = get_profile_status(name)
                ext_exists = os.path.exists(os.path.join(p_dir, "ghost_stealth_extension"))
                profiles.append({
                    "id": name,
                    "name": name.capitalize(),
                    "status": status,
                    "pid": pid,
                    "stealth_engine": "Manifest V3 (Apple GPU / Canvas / WebRTC Kill)" if ext_exists else "Standard",
                    "path": p_dir
                })
    return profiles

class GhostBridgeHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        # Log simplificado no terminal
        try:
            if sys.stdout:
                sys.stdout.write(f"[GhostBridge] {self.command} {self.path}\n")
                sys.stdout.flush()
        except Exception:
            pass

    def send_cors_headers(self):
        origin = self.headers.get('Origin', '')
        if origin and origin in ALLOWED_ORIGINS:
            self.send_header('Access-Control-Allow-Origin', origin)
            self.send_header('Vary', 'Origin')
        elif not origin:
            # Requisições não-navegador (curl, scripts locais, same-origin)
            self.send_header('Access-Control-Allow-Origin', '*')
        # Origem desconhecida: sem ACAO → o navegador bloqueia a resposta.
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header(
            'Access-Control-Allow-Headers',
            'Content-Type, Authorization, X-Requested-With, X-Ghost-Admin-Token'
        )
        if self.headers.get('Access-Control-Request-Private-Network') == 'true':
            self.send_header('Access-Control-Allow-Private-Network', 'true')

    def _is_supabase_admin(self):
        """Valida o JWT do Supabase e exige app_metadata.role == 'admin'."""
        auth = self.headers.get('Authorization', '')
        token = auth[7:].strip() if auth.lower().startswith('bearer ') else ''
        if not token:
            return False
        try:
            req = urllib.request.Request(
                f"{SUPABASE_URL}/auth/v1/user",
                headers={
                    "apikey": SUPABASE_ANON_KEY,
                    "Authorization": f"Bearer {token}"
                }
            )
            with urllib.request.urlopen(req, timeout=6, context=SSL_CONTEXT) as resp:
                user = json.loads(resp.read().decode('utf-8'))
            return (user.get('app_metadata') or {}).get('role') == 'admin'
        except Exception:
            return False

    def require_admin(self):
        """Aceita o token local do daemon OU um JWT de admin do Supabase."""
        expected = get_admin_token()
        received = self.headers.get('X-Ghost-Admin-Token', '')
        if expected and hmac.compare_digest(str(received), str(expected)):
            return True
        if self._is_supabase_admin():
            return True
        self.send_json({"error": "admin_unauthorized"}, code=401)
        return False

    def do_OPTIONS(self):
        self.send_response(200)
        self.send_cors_headers()
        self.end_headers()

    def send_json(self, data, code=200):
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_cors_headers()
        self.end_headers()
        self.wfile.write(json.dumps(data).encode('utf-8'))

    def parse_body(self):
        content_length = int(self.headers.get('Content-Length', 0))
        if content_length > 0:
            body = self.rfile.read(content_length).decode('utf-8')
            try:
                return json.loads(body)
            except Exception:
                return urllib.parse.parse_qs(body)
        return {}

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        params = urllib.parse.parse_qs(parsed.query)

        # AUTH STATUS
        if parsed.path == '/api/auth/status':
            self.send_json({"code": 0, "auth": auth_guard.get_status()})
            return

        # ADMIN TOKEN CHECK (usado pelo Studio antes de abrir o painel)
        if parsed.path == '/api/auth/admin_check':
            if not self.require_admin():
                return
            self.send_json({"code": 0, "admin": True})
            return

        # LIST ISSUED LICENSES (ADMIN MASTER)
        if parsed.path == '/api/auth/issued_licenses':
            if not self.require_admin():
                return
            self.send_json({"code": 0, "licenses": auth_guard.get_issued_licenses()})
            return

        # LAUNCH SCRCPY NATIVE VIA GET (TELA SOLTA)
        if parsed.path == '/api/phone/launch_native':
            musa = params.get('musa', ['Musa'])[0]
            pkg = params.get('package', ['com.instagram.android'])[0]
            if pkg:
                run_adb_async(['shell', 'monkey', '-p', pkg, '1'])

            if not is_scrcpy_running():
                scrcpy_bin = get_scrcpy_bin()
                device_serial = get_connected_device_serial()
                cmd = [scrcpy_bin]
                if device_serial:
                    cmd += ['-s', device_serial]
                cmd += [
                    '--window-title', f'GhostPhone™ • {musa}',
                    '--always-on-top',
                    '--stay-awake',
                    '--window-width', '440'
                ]
                creationflags = 0x08000000 if IS_WINDOWS else 0
                subprocess.Popen(cmd, creationflags=creationflags)

            self.send_json({"code": 0, "status": "native_window_launched", "musa": musa})
            return

        # 1. STATUS
        if parsed.path == '/status':
            self.send_json({
                "code": 0,
                "status": "online",
                "engine": "GhostLens Stealth 2.0 (GhostStealth Engine 2.0)",
                "port": PORT,
                "profiles_count": len(list_profiles()),
                "auth": auth_guard.get_status()
            })

        # DIAGNÓSTICO DO MOTOR ANDROID (uso local, sem exigir licença)
        elif parsed.path == '/api/android_diag':
            emu_bin = find_emulator_bin()
            avd_config = os.path.expanduser("~/.android/avd/ghostphone_musa.avd/config.ini")
            avd_values = {}
            try:
                with open(avd_config, "r", encoding="utf-8", errors="ignore") as f:
                    for line in f:
                        if "=" in line and not line.strip().startswith("#"):
                            k, v = line.split("=", 1)
                            if k.strip() in ("hw.cpu.arch", "abi.type", "image.sysdir.1", "hw.mainKeys", "hw.ramSize", "hw.gpu.mode"):
                                avd_values[k.strip()] = v.strip()
            except Exception:
                pass
            image_x86 = False
            image_arm64 = False
            platform_tools_exists = False
            for d in get_bin_search_dirs():
                root = os.path.join(d, "android-sdk", "system-images", "android-30", "default")
                image_x86 = image_x86 or os.path.isdir(os.path.join(root, "x86_64"))
                image_arm64 = image_arm64 or os.path.isdir(os.path.join(root, "arm64-v8a"))
                platform_tools_exists = platform_tools_exists or os.path.isdir(os.path.join(d, "android-sdk", "platform-tools"))
            self.send_json({
                "code": 0,
                "platform": platform.system(),
                "host_arch": platform.machine(),
                "emulator_bin": emu_bin,
                "emulator_exists": bool(emu_bin and os.path.exists(emu_bin)),
                "avd_config": avd_config,
                "avd_exists": os.path.exists(avd_config),
                "avd_values": avd_values,
                "image_x86_64_exists": image_x86,
                "image_arm64_exists": image_arm64,
                "platform_tools_exists": platform_tools_exists,
                "adb_devices": run_adb(['devices']),
                "virtualization_enabled": check_virtualization_windows(),
                "emulator_log": ANDROID_EMULATOR_LOG,
                "emulator_log_tail": read_log_tail(ANDROID_EMULATOR_LOG, 3500),
                "last_boot_error": LAST_BOOT_ERROR,
                "boot_in_progress": BOOT_LOCK.locked()
            })
            return

        # VERIFICADOR DE COMPATIBILIDADE DO PC (uso local, sem licença)
        elif parsed.path == '/api/compatibility':
            self.send_json(build_compatibility_report())
            return

        # GUARDA DE SEGURANÇA ANTIPIRATARIA (GHOSTPHONE HWID LOCK)
        elif (
            parsed.path.startswith('/api/phone/')
            or parsed.path.startswith('/api/env/')
            or parsed.path == '/launch'
        ) and not auth_guard.is_active:
            self.send_json({
                "code": 403,
                "error": "🔒 ACESSO BLOQUEADO: Máquina não autorizada ou assinatura pendente.",
                "hwid": auth_guard.hwid,
                "status": "unauthorized"
            }, code=403)
            return

        # STORE: STATUS DOS APPS INSTALADOS NO ANDROID
        elif parsed.path == '/api/phone/apps':
            serial = get_connected_device_serial()
            apps = {}
            for app_key, package_name in STORE_APP_PACKAGES.items():
                apps[app_key] = bool(serial and package_installed(package_name, serial))
            self.send_json({
                "code": 0,
                "device": serial,
                "apps": apps,
                "aurora_available": True
            })
            return

        # GHOSTPHONE CLOUD ANDROID STREAM PLAYER
        elif parsed.path in ('/ghostphone', '/player'):
            possible_players = [
                os.path.join(BASE_DIR, 'ghostphone_player.html'),
                os.path.join(BASE_DIR, 'player.html'),
                os.path.join(EROS_DIR, 'player.html'),
                os.path.join(EROS_DIR, 'public', 'player.html'),
                os.path.join(os.getcwd(), 'player.html')
            ]
            content = None
            for p_path in possible_players:
                if os.path.exists(p_path):
                    try:
                        with open(p_path, 'rb') as f:
                            content = f.read()
                        break
                    except Exception:
                        pass
            if content:
                self.send_response(200)
                self.send_header('Content-Type', 'text/html; charset=utf-8')
                self.send_header('Content-Length', str(len(content)))
                self.send_cors_headers()
                self.end_headers()
                self.wfile.write(content)
                return
            else:
                self.send_json({"error": "Player não encontrado"}, code=404)
                return

        # GHOSTLENS STUDIO WEB INTERFACE
        elif parsed.path in ('/', '/studio', '/ghostlens', '/ghostlens_studio.html', '/index.html'):
            possible_paths = [
                os.path.join(EROS_DIR, 'index.html'),
                os.path.join(EROS_DIR, 'ghostlens_studio.html'),
                os.path.join(BASE_DIR, 'ghostlens_studio.html'),
                os.path.join(BASE_DIR, 'index.html'),
                os.path.join(os.getcwd(), 'ghostlens_studio.html'),
                os.path.join(os.getcwd(), 'index.html'),
                os.path.join(EROS_DIR, 'public', 'index.html'),
                os.path.join(BASE_DIR, 'daemon', 'ghostlens_studio.html'),
            ]
            content = None
            for p_path in possible_paths:
                if os.path.exists(p_path):
                    try:
                        with open(p_path, 'rb') as f:
                            content = f.read()
                        break
                    except Exception:
                        pass
            if content:
                self.send_response(200)
                self.send_header('Content-Type', 'text/html; charset=utf-8')
                self.send_header('Content-Length', str(len(content)))
                self.send_cors_headers()
                self.end_headers()
                self.wfile.write(content)
                return
            else:
                self.send_json({"error": "GhostLens Studio não encontrado"}, code=404)
                return

        # 2. LIST PROFILES (/api/env/list ou /profiles)
        elif parsed.path in ('/api/env/list', '/profiles'):
            profs = list_profiles()
            self.send_json({
                "code": 0,
                "data": {
                    "total": len(profs),
                    "list": profs
                }
            })

        # 3. LAUNCH INSTANCE (/launch ou /api/env/start)
        elif parsed.path in ('/launch', '/api/env/start'):
            musa = params.get('musa', params.get('envId', ['luana']))[0]
            proxy = params.get('proxy', [''])[0]
            device = params.get('device', ['iphone16promax'])[0]
            ios = params.get('ios', ['18_2'])[0]
            app = params.get('app', ['instagram'])[0]
            default_url = 'https://www.tiktok.com/' if app == 'tiktok' else 'https://www.instagram.com/'
            target_url = params.get('url', [default_url])[0]

            script_path = resolve_project_script('launch_isolated_musa.sh')
            if not script_path:
                self.send_json({
                    "code": 1,
                    "error": "launch_isolated_musa.sh não encontrado nesta instalação."
                }, code=501)
                return
            subprocess.Popen(['bash', script_path, musa, proxy, device, ios, '', target_url], creationflags=NO_WINDOW)

            self.send_json({
                "code": 0,
                "status": "ok",
                "launched": True,
                "musa": musa,
                "device": device,
                "app": app,
                "url": target_url
            })

        # 4. STOP INSTANCE (/stop ou /api/env/stop)
        elif parsed.path in ('/stop', '/api/env/stop'):
            musa = params.get('musa', params.get('envId', ['']))[0]
            stopped = False
            if musa:
                status, pid = get_profile_status(musa)
                if pid:
                    try:
                        os.kill(pid, signal.SIGTERM)
                        stopped = True
                    except Exception:
                        pass

            self.send_json({
                "code": 0,
                "status": "stopped" if stopped else "not_running",
                "musa": musa
            })

        # 5. GHOSTPHONE API: DEVICES
        elif parsed.path == '/api/phone/devices':
            out = run_adb(['devices', '-l'])
            devs = []
            for line in out.splitlines()[1:]:
                line = line.strip()
                if line and not line.startswith('*'):
                    parts = line.split()
                    devs.append({"id": parts[0], "status": parts[1] if len(parts) > 1 else "device", "info": line})
            self.send_json({
                "code": 0,
                "devices": devs,
                "count": len(devs),
                "current": devs[0]["id"] if devs else None,
                "adb_bin": ADB_BIN
            })

        # 6. GHOSTPHONE API: SCREENCAP STFXM (ULTRA FAST JPEG 540x1200)
        elif parsed.path == '/api/phone/screencap':
            frame = get_fast_screencap()
            if frame:
                self.send_response(200)
                self.send_header('Content-Type', 'image/jpeg')
                self.send_header('Content-Length', str(len(frame)))
                self.send_header('Cache-Control', 'no-cache, no-store, must-revalidate')
                self.send_cors_headers()
                self.end_headers()
                self.wfile.write(frame)
                return
            self.send_json({"error": "Erro ao capturar tela"}, code=500)
            return

        # 6.1 GHOSTPHONE API: LISTAR DCIM/Camera
        elif parsed.path == '/api/phone/dcim':
            out = run_adb(['shell', 'ls', '-1', '/storage/emulated/0/DCIM/Camera']) or ''
            allowed_ext = ('.jpg', '.jpeg', '.png', '.webp', '.mp4')
            files = []
            for raw in out.splitlines():
                name = raw.strip()
                if not name or name.startswith('ls:') or not re.fullmatch(r'[A-Za-z0-9._-]+', name):
                    continue
                if name.lower().endswith(allowed_ext):
                    files.append({"name": name, "is_video": name.lower().endswith('.mp4')})
            self.send_json({"code": 0, "files": files})
            return

        # 6.2 GHOSTPHONE API: LER ARQUIVO DA DCIM/Camera
        elif parsed.path == '/api/phone/dcim_file':
            qs = parse_qs(parsed.query)
            name = (qs.get('name') or [''])[0].strip()
            if not re.fullmatch(r'[A-Za-z0-9._-]+', name):
                self.send_json({"error": "invalid_filename"}, code=400)
                return
            local_tmp = tmp_path(f"dcim_{name}")
            device_path = f'/storage/emulated/0/DCIM/Camera/{name}'
            run_adb(['pull', device_path, local_tmp])
            if not os.path.exists(local_tmp):
                self.send_json({"error": "not_found"}, code=404)
                return
            with open(local_tmp, 'rb') as f:
                data = f.read()
            try:
                os.remove(local_tmp)
            except Exception:
                pass
            ext = os.path.splitext(name)[1].lower()
            ctype = 'video/mp4' if ext == '.mp4' else ('image/png' if ext == '.png' else ('image/webp' if ext == '.webp' else 'image/jpeg'))
            self.send_response(200)
            self.send_header('Content-Type', ctype)
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Cache-Control', 'no-cache, no-store, must-revalidate')
            self.send_cors_headers()
            self.end_headers()
            self.wfile.write(data)
            return

        # 7. GHOSTPHONE API: SPECS
        elif parsed.path == '/api/phone/specs':
            active = is_scrcpy_running()
            self.send_json({
                "code": 0,
                "scrcpy_active": active,
                "device": "Samsung Galaxy S24 Ultra (SM-S928B)",
                "system": "Android 14 (OneUI 6.1 • ARM64)",
                "carrier": "Telefônica Brasil (Vivo 4G Móvel)",
                "ip": "191.26.159.69 (CGNAT)",
                "imei": "354891108429185",
                "android_id": "9a4f21b778c0e12a",
                "resolution": "1080x2400",
                "dpi": 420
            })

        # 7.1 GHOSTPHONE API: CHECK NETWORK TYPE (4G/5G vs WI-FI LOCAL ANTI-BAN CHECK)
        elif parsed.path == '/api/phone/check_network':
            try:
                req = urllib.request.Request("http://ip-api.com/json", headers={"User-Agent": "GhostPhone/2.0"})
                with urllib.request.urlopen(req, timeout=3) as resp:
                    net_info = json.loads(resp.read().decode())
                    isp = net_info.get("isp", "Desconhecido")
                    org = net_info.get("org", "")
                    ip = net_info.get("query", "")
                    city = net_info.get("city", "")
                    region = net_info.get("regionName", "")
                    
                    mobile_keywords = ["vivo", "telefonica", "telefônica", "claro", "tim", "algar", "mobile", "cellular", "cgnat", "4g", "5g", "lte"]
                    is_mobile = any(k in isp.lower() or k in org.lower() for k in mobile_keywords)
                    
                    self.send_json({
                        "code": 0,
                        "is_mobile": is_mobile,
                        "network_type": "4G / 5G Celular Móvel" if is_mobile else "Wi-Fi Local",
                        "isp": isp,
                        "org": org,
                        "ip": ip,
                        "city": city,
                        "region": region
                    })
                    return
            except Exception as e:
                self.send_json({
                    "code": 0,
                    "is_mobile": False,
                    "network_type": "Wi-Fi Local",
                    "isp": "Local",
                    "ip": "127.0.0.1",
                    "error": str(e)
                })
                return

        # 8. DOWNLOAD & REQUISITOS DE SISTEMA
        elif parsed.path in ('/download', '/baixar'):
            dl_path = os.path.join(BASE_DIR, 'download.html')
            if os.path.isfile(dl_path):
                with open(dl_path, 'rb') as f:
                    data = f.read()
                self.send_response(200)
                self.send_header('Content-Type', 'text/html; charset=utf-8')
                self.send_header('Content-Length', str(len(data)))
                self.send_cors_headers()
                self.end_headers()
                self.wfile.write(data)
                return

        # 8.1 GHOST STUDIO PRO: EDITOR MULTI-TRILHA SERVIDO PELO DAEMON LOCAL
        elif parsed.path in ('/editor', '/editor/'):
            editor_path = os.path.join(BASE_DIR, 'editor.html')
            if os.path.isfile(editor_path):
                with open(editor_path, 'rb') as f:
                    data = f.read()
                self.send_response(200)
                self.send_header('Content-Type', 'text/html; charset=utf-8')
                self.send_header('Content-Length', str(len(data)))
                self.send_cors_headers()
                self.end_headers()
                self.wfile.write(data)
                return
            self.send_json({"error": "Editor não encontrado nesta instalação"}, code=404)
            return

        # 8.2 VERIFICADOR DE COMPATIBILIDADE SERVIDO PELO DAEMON LOCAL
        elif parsed.path in ('/compatibility', '/compatibilidade', '/compatibility/'):
            compat_path = os.path.join(BASE_DIR, 'compatibility.html')
            if os.path.isfile(compat_path):
                with open(compat_path, 'rb') as f:
                    data = f.read()
                self.send_response(200)
                self.send_header('Content-Type', 'text/html; charset=utf-8')
                self.send_header('Content-Length', str(len(data)))
                self.send_cors_headers()
                self.end_headers()
                self.wfile.write(data)
                return
            self.send_json({"error": "Verificador não encontrado nesta instalação"}, code=404)
            return

        # 9. STATIC FILES (piexif.min.js, CSS, PNG, etc.)
        else:
            rel_path = urllib.parse.unquote(parsed.path.lstrip('/'))
            base_real = os.path.realpath(BASE_DIR)
            file_path = os.path.realpath(os.path.join(base_real, rel_path))
            # Impede path traversal (GET /../../etc/passwd, etc.)
            if not (file_path == base_real or file_path.startswith(base_real + os.sep)):
                self.send_json({"error": "Endpoint não encontrado"}, code=404)
                return
            if os.path.isfile(file_path):
                content_type, _ = mimetypes.guess_type(file_path)
                if not content_type:
                    content_type = 'application/octet-stream'
                try:
                    with open(file_path, 'rb') as f:
                        data = f.read()
                    self.send_response(200)
                    self.send_header('Content-Type', content_type)
                    self.send_header('Content-Length', str(len(data)))
                    self.send_cors_headers()
                    self.end_headers()
                    self.wfile.write(data)
                    return
                except Exception:
                    pass
            self.send_json({"error": "Endpoint não encontrado"}, code=404)


    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)

        # Processamento local exige licença ativa
        protected_paths = {
            '/interpolate', '/api/video/interpolate',
            '/enhance', '/api/video/enhance_4k',
            '/voice_fx', '/api/audio/voice_fx',
            '/extract_audio', '/api/editor/extract_audio',
            '/trim_clip', '/api/editor/trim_clip',
            '/render_timeline', '/api/editor/render_timeline',
            '/transcode', '/api/editor/transcode',
        }
        if parsed.path in protected_paths and not auth_guard.is_active:
            self.send_json({
                "code": 403,
                "error": "🔒 Licença inativa. Ative sua chave para usar o processamento local."
            }, code=403)
            return

        # 60 FPS LOCAL: incluído nos planos Pro/Agency/Master.
        if parsed.path in ('/interpolate', '/api/video/interpolate') and not local_interpolation_allowed():
            self.send_json({
                "code": 403,
                "status": "plan_required",
                "required_plan": "PRO",
                "error": "⚡ A interpolação 60 FPS local está incluída nos planos Pro, Agency e Master. Faça upgrade para liberar."
            }, code=403)
            return

        # 0.4 GHOST STUDIO PRO: CONVERTER WEBM/MOV DA EXPORTAÇÃO EM MP4
        if parsed.path in ('/transcode', '/api/editor/transcode'):
            content_length = int(self.headers.get('Content-Length', 0))
            if content_length <= 0:
                self.send_json({"error": "Nenhum vídeo enviado"}, code=400)
                return
            if content_length > 500 * 1024 * 1024:
                self.send_json({"error": "Vídeo muito grande (máximo 500 MB)"}, code=413)
                return

            fps = urllib.parse.parse_qs(parsed.query).get("fps", [""])[0]
            if fps and fps not in {"24", "30", "60"}:
                self.send_json({"error": "FPS de exportação inválido"}, code=400)
                return
            fps_args = ["-vf", f"fps={fps}"] if fps else []

            in_tmp = tmp_path(".webm")
            out_tmp = tmp_path(".mp4")
            try:
                with open(in_tmp, "wb") as f:
                    remaining = content_length
                    while remaining > 0:
                        chunk = self.rfile.read(min(remaining, 1024 * 1024))
                        if not chunk:
                            break
                        f.write(chunk)
                        remaining -= len(chunk)

                ffmpeg_bin = find_binary("ffmpeg")
                cmd = [
                    ffmpeg_bin, "-y",
                    "-i", in_tmp,
                    *fps_args,
                    "-c:v", "libx264",
                    "-preset", "veryfast",
                    "-crf", "20",
                    "-pix_fmt", "yuv420p",
                    "-c:a", "aac",
                    "-b:a", "192k",
                    "-map_metadata", "-1",
                    "-movflags", "+faststart",
                    out_tmp
                ]
                res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=600, creationflags=NO_WINDOW)
                if res.returncode == 0 and os.path.exists(out_tmp):
                    file_size = os.path.getsize(out_tmp)
                    self.send_response(200)
                    self.send_header('Content-Type', 'video/mp4')
                    self.send_header('Content-Length', str(file_size))
                    self.send_header('Content-Disposition', 'attachment; filename="ghost_studio_pro.mp4"')
                    self.send_cors_headers()
                    self.end_headers()
                    with open(out_tmp, "rb") as f:
                        while True:
                            chunk = f.read(1024 * 1024)
                            if not chunk:
                                break
                            self.wfile.write(chunk)
                    return
                err_msg = res.stderr.decode('utf-8', errors='ignore')[-400:]
                self.send_json({"error": f"Falha ao converter para MP4: {err_msg}"}, code=500)
                return
            except subprocess.TimeoutExpired:
                self.send_json({"error": "A conversão para MP4 excedeu 10 minutos"}, code=504)
                return
            except Exception as exc:
                self.send_json({"error": f"Falha na conversão: {exc}"}, code=500)
                return
            finally:
                try:
                    if os.path.exists(in_tmp): os.remove(in_tmp)
                    if os.path.exists(out_tmp): os.remove(out_tmp)
                except Exception:
                    pass

        # 0. INTERPOLAÇÃO NATIVA DE VÍDEO 60 FPS (LOCAL FFmpeg OPTICAL FLOW)
        if parsed.path in ('/interpolate', '/api/video/interpolate'):
            content_length = int(self.headers.get('Content-Length', 0))
            if content_length == 0:
                self.send_json({"error": "Nenhum arquivo enviado"}, code=400)
                return

            in_tmp = tmp_path(".mp4")
            out_tmp = tmp_path(".mp4")

            with open(in_tmp, "wb") as f:
                remaining = content_length
                while remaining > 0:
                    chunk = self.rfile.read(min(remaining, 65536))
                    if not chunk:
                        break
                    f.write(chunk)
                    remaining -= len(chunk)

            ffmpeg_bin = find_binary("ffmpeg")

            cmd = [
                ffmpeg_bin, "-y",
                "-i", in_tmp,
                "-vf", "minterpolate=fps=60:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1",
                "-c:v", "libx264",
                "-preset", "veryfast",
                "-crf", "18",
                "-c:a", "aac",
                "-b:a", "192k",
                "-map_metadata", "-1",
                "-fflags", "+bitexact",
                "-flags:v", "+bitexact",
                "-flags:a", "+bitexact",
                "-metadata", "make=Apple",
                "-metadata", "model=iPhone 16 Pro",
                "-metadata", "software=18.1",
                "-metadata:s:v", "handler_name=Core Media Video",
                "-metadata:s:a", "handler_name=Core Media Audio",
                "-brand", "mp42",
                "-movflags", "+faststart",
                out_tmp
            ]

            res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=NO_WINDOW)
            if res.returncode == 0 and os.path.exists(out_tmp):
                file_size = os.path.getsize(out_tmp)
                self.send_response(200)
                self.send_header('Content-Type', 'video/mp4')
                self.send_header('Content-Length', str(file_size))
                self.send_header('Content-Disposition', 'attachment; filename="video_60fps_apple.mp4"')
                self.send_cors_headers()
                self.end_headers()
                with open(out_tmp, "rb") as f:
                    while True:
                        chunk = f.read(65536)
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                try:
                    if os.path.exists(in_tmp): os.remove(in_tmp)
                    if os.path.exists(out_tmp): os.remove(out_tmp)
                except Exception:
                    pass
                return
            else:
                err_msg = res.stderr.decode('utf-8', errors='ignore')[-300:]
                self.send_json({"error": f"Falha na interpolação: {err_msg}"}, code=500)
                return

        # 0.1 GHOST STUDIO FX: REMASTERIZAÇÃO & UPSCALE 4K COM IA / MUSA GLOW
        if parsed.path in ('/enhance', '/api/video/enhance_4k'):
            content_length = int(self.headers.get('Content-Length', 0))
            if content_length == 0:
                self.send_json({"error": "Nenhum arquivo enviado"}, code=400)
                return

            query_params = urllib.parse.parse_qs(parsed.query)
            preset = query_params.get('preset', [self.headers.get('X-Enhance-Preset', '4k_cinematic')])[0]

            in_tmp = tmp_path(".mp4")
            out_tmp = tmp_path(".mp4")

            with open(in_tmp, "wb") as f:
                remaining = content_length
                while remaining > 0:
                    chunk = self.rfile.read(min(remaining, 65536))
                    if not chunk:
                        break
                    f.write(chunk)
                    remaining -= len(chunk)

            ffmpeg_bin = find_binary("ffmpeg")

            # Define filtro baseado na engenharia reversa do CapCut (Metal Denoise + Unsharp + Tone Curve)
            if preset == 'musa_glow':
                # Soft skin glow + beauty lighting + 1080p remaster
                vf = "scale='if(gt(ih,iw),-2,1920)':'if(gt(ih,iw),1920,-2)':flags=lanczos,hqdn3d=2.0:2.0:4:4,unsharp=3:3:0.9:3:3:0.0,eq=contrast=1.04:saturation=1.16:gamma=1.02"
                filename = "video_musa_glow_hd.mp4"
            elif preset == 'combo_60fps_4k':
                # Optical flow 60 FPS + 4K Ultra HD
                vf = "minterpolate=fps=60:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1,scale='if(gt(ih,iw),-2,3840)':'if(gt(ih,iw),3840,-2)':flags=lanczos,unsharp=5:5:1.1:5:5:0.0,eq=contrast=1.05:saturation=1.12"
                filename = "video_combo_60fps_4k.mp4"
            else: # 4k_cinematic default
                # 4K Ultra HD + Apple Metal Denoise & Sharpen
                vf = "scale='if(gt(ih,iw),-2,3840)':'if(gt(ih,iw),3840,-2)':flags=lanczos,unsharp=5:5:1.1:5:5:0.0,hqdn3d=1.2:1.2:3:3,eq=contrast=1.06:saturation=1.12:brightness=0.01"
                filename = "video_4k_ultra_hd_apple.mp4"

            cmd = [
                ffmpeg_bin, "-y",
                "-i", in_tmp,
                "-vf", vf,
                "-c:v", "libx264",
                "-preset", "ultrafast",
                "-crf", "18",
                "-c:a", "aac",
                "-b:a", "256k",
                "-map_metadata", "-1",
                "-fflags", "+bitexact",
                "-flags:v", "+bitexact",
                "-flags:a", "+bitexact",
                "-metadata", "make=Apple",
                "-metadata", "model=iPhone 16 Pro",
                "-metadata", "software=18.1",
                "-metadata:s:v", "handler_name=Core Media Video",
                "-metadata:s:a", "handler_name=Core Media Audio",
                "-brand", "mp42",
                "-movflags", "+faststart",
                out_tmp
            ]

            res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=NO_WINDOW)
            if res.returncode == 0 and os.path.exists(out_tmp):
                file_size = os.path.getsize(out_tmp)
                self.send_response(200)
                self.send_header('Content-Type', 'video/mp4')
                self.send_header('Content-Length', str(file_size))
                self.send_header('Content-Disposition', f'attachment; filename="{filename}"')
                self.send_cors_headers()
                self.end_headers()
                with open(out_tmp, "rb") as f:
                    while True:
                        chunk = f.read(65536)
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                try:
                    if os.path.exists(in_tmp): os.remove(in_tmp)
                    if os.path.exists(out_tmp): os.remove(out_tmp)
                except Exception:
                    pass
                return
            else:
                err_msg = res.stderr.decode('utf-8', errors='ignore')[-300:]
                self.send_json({"error": f"Falha no processamento 4K: {err_msg}"}, code=500)
                return

        # 0.2 GHOST STUDIO FX: LABORATÓRIO DE VOZ & AUDIO FX
        if parsed.path in ('/voice_fx', '/api/audio/voice_fx'):
            content_length = int(self.headers.get('Content-Length', 0))
            if content_length == 0:
                self.send_json({"error": "Nenhum áudio enviado"}, code=400)
                return

            query_params = urllib.parse.parse_qs(parsed.query)
            preset = query_params.get('preset', [self.headers.get('X-Voice-Preset', 'sensual_whisper')])[0]

            in_tmp = tmp_path(".mp3")
            out_tmp = tmp_path(".mp3")

            with open(in_tmp, "wb") as f:
                remaining = content_length
                while remaining > 0:
                    chunk = self.rfile.read(min(remaining, 65536))
                    if not chunk:
                        break
                    f.write(chunk)
                    remaining -= len(chunk)

            ffmpeg_bin = find_binary("ffmpeg")

            # Presets extraídos dos DSPs e algoritmos do CapCut e ElevenLabs (16 Presets Pro)
            voice_filters = {
                # Sensual & Hot
                'sensual_whisper': "equalizer=f=220:t=q:w=1.5:g=3.5,equalizer=f=3500:t=q:w=1.0:g=2.0,treble=g=3.5:f=7000,chorus=0.7:0.8:25:0.4:0.25:2,alimiter=limit=0.95",
                'asmr_breath': "highpass=f=120,equalizer=f=5000:t=q:w=1.5:g=4.0,treble=g=5.0:f=9000,compand=attacks=0.02:decays=0.2:points=-60/-60|-30/-15|-10/-5|0/-1,alimiter=limit=0.95",
                'deep_intimate': "asetrate=44100*0.8909,atempo=1/0.8909,bass=g=3.5:f=180,alimiter=limit=0.95",
                'sensual_moan_reverb': "equalizer=f=300:t=q:w=1.2:g=2.5,treble=g=2.5:f=6000,aecho=0.8:0.7:40:0.35,alimiter=limit=0.95",
                # Modulação de Timbre & Idade
                'femme_pitch': "asetrate=44100*1.1892,atempo=1/1.1892,equalizer=f=3000:t=q:w=1.5:g=2.0,alimiter=limit=0.95",
                'young_girl': "asetrate=44100*1.3348,atempo=1/1.3348,equalizer=f=3500:t=q:w=1.5:g=2.5,alimiter=limit=0.95",
                'mature_woman': "asetrate=44100*0.8909,atempo=1/0.8909,equalizer=f=250:t=q:w=1.5:g=2.0,alimiter=limit=0.95",
                'chipmunk_fun': "asetrate=44100*1.5874,atempo=1/1.5874,alimiter=limit=0.95",
                # Estúdio & Masterização
                'studio_crystal': "highpass=f=80,equalizer=f=250:t=q:w=1.2:g=-2,equalizer=f=4000:t=q:w=1.0:g=3,treble=g=2.5:f=8000,alimiter=limit=0.95",
                'podcast_master': "highpass=f=70,equalizer=f=200:t=q:w=1.2:g=2.0,equalizer=f=3000:t=q:w=1.0:g=2.5,compand=attacks=0.01:decays=0.1:points=-70/-70|-20/-10|0/-1,alimiter=limit=0.95",
                'radio_fm': "bandpass=f=1800:width_type=h:w=2600,compand=attacks=0.01:decays=0.1:points=-60/-60|-20/-6|0/-0.5,alimiter=limit=0.95",
                'phone_call': "bandpass=f=1700:width_type=h:w=1400,equalizer=f=1200:t=q:w=1.0:g=4,alimiter=limit=0.95",
                # Ambientes & Efeitos Especiais
                'bathroom_echo': "aecho=0.8:0.88:30|50:0.4|0.3,equalizer=f=800:t=q:w=1.0:g=2.0,alimiter=limit=0.95",
                'bedroom_acoustic': "lowpass=f=6000,equalizer=f=250:t=q:w=1.5:g=2.0,compand=attacks=0.05:decays=0.2:points=-60/-60|-15/-8|0/-1,alimiter=limit=0.95",
                'club_night': "bass=g=6.0:f=100,equalizer=f=2500:t=q:w=1.0:g=-3.0,aecho=0.8:0.7:80|140:0.3|0.2,alimiter=limit=0.95",
                'cathedral_reverb': "aecho=0.8:0.85:120|240|360:0.5|0.35|0.2,highpass=f=100,alimiter=limit=0.95"
            }
            af = voice_filters.get(preset, voice_filters['sensual_whisper'])
            filename = f"audio_modulado_{preset}.mp3"

            cmd = [
                ffmpeg_bin, "-y",
                "-i", in_tmp,
                "-af", af,
                "-c:a", "libmp3lame",
                "-b:a", "192k",
                "-map_metadata", "-1",
                "-metadata", "title=Voice Master",
                "-metadata", "artist=GhostLens Studio",
                out_tmp
            ]

            res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=NO_WINDOW)
            if res.returncode == 0 and os.path.exists(out_tmp):
                file_size = os.path.getsize(out_tmp)
                self.send_response(200)
                self.send_header('Content-Type', 'audio/mpeg')
                self.send_header('Content-Length', str(file_size))
                self.send_header('Content-Disposition', f'attachment; filename="{filename}"')
                self.send_cors_headers()
                self.end_headers()
                with open(out_tmp, "rb") as f:
                    while True:
                        chunk = f.read(65536)
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                try:
                    if os.path.exists(in_tmp): os.remove(in_tmp)
                    if os.path.exists(out_tmp): os.remove(out_tmp)
                except Exception:
                    pass
                return
            else:
                err_msg = res.stderr.decode('utf-8', errors='ignore')[-300:]
                self.send_json({"error": f"Falha no efeito de voz: {err_msg}"}, code=500)
                return

        # 0.3 GHOST STUDIO FX EDITOR: EXTRAIR ÁUDIO DO VÍDEO
        if parsed.path in ('/extract_audio', '/api/editor/extract_audio'):
            content_length = int(self.headers.get('Content-Length', 0))
            if content_length == 0:
                self.send_json({"error": "Nenhum arquivo enviado"}, code=400)
                return

            in_tmp = tmp_path(".mp4")
            out_tmp = tmp_path(".mp3")

            with open(in_tmp, "wb") as f:
                remaining = content_length
                while remaining > 0:
                    chunk = self.rfile.read(min(remaining, 65536))
                    if not chunk: break
                    f.write(chunk)
                    remaining -= len(chunk)

            ffmpeg_bin = find_binary("ffmpeg")

            cmd = [
                ffmpeg_bin, "-y",
                "-i", in_tmp,
                "-vn",
                "-c:a", "libmp3lame",
                "-b:a", "192k",
                "-map_metadata", "-1",
                "-metadata", "title=Extracted Audio",
                "-metadata", "artist=GhostLens Editor",
                out_tmp
            ]
            res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=NO_WINDOW)
            if res.returncode == 0 and os.path.exists(out_tmp):
                file_size = os.path.getsize(out_tmp)
                self.send_response(200)
                self.send_header('Content-Type', 'audio/mpeg')
                self.send_header('Content-Length', str(file_size))
                self.send_header('Content-Disposition', 'attachment; filename="audio_extraido.mp3"')
                self.send_cors_headers()
                self.end_headers()
                with open(out_tmp, "rb") as f:
                    while True:
                        chunk = f.read(65536)
                        if not chunk: break
                        self.wfile.write(chunk)
                try:
                    if os.path.exists(in_tmp): os.remove(in_tmp)
                    if os.path.exists(out_tmp): os.remove(out_tmp)
                except Exception: pass
                return
            else:
                err_msg = res.stderr.decode('utf-8', errors='ignore')[-300:]
                self.send_json({"error": f"Falha na extração de áudio: {err_msg}"}, code=500)
                return

        # 0.4 GHOST STUDIO FX EDITOR: CORTAR / FATIAR CLIPE (TRIM / SPLIT)
        if parsed.path in ('/trim_clip', '/api/editor/trim_clip'):
            content_length = int(self.headers.get('Content-Length', 0))
            if content_length == 0:
                self.send_json({"error": "Nenhum arquivo enviado"}, code=400)
                return

            query_params = urllib.parse.parse_qs(parsed.query)
            start_sec = query_params.get('start', [self.headers.get('X-Trim-Start', '0')])[0]
            end_sec = query_params.get('end', [self.headers.get('X-Trim-End', '')])[0]

            in_tmp = tmp_path(".mp4")
            out_tmp = tmp_path(".mp4")

            with open(in_tmp, "wb") as f:
                remaining = content_length
                while remaining > 0:
                    chunk = self.rfile.read(min(remaining, 65536))
                    if not chunk: break
                    f.write(chunk)
                    remaining -= len(chunk)

            ffmpeg_bin = find_binary("ffmpeg")

            cmd = [ffmpeg_bin, "-y", "-ss", str(start_sec)]
            if end_sec:
                cmd.extend(["-to", str(end_sec)])
            cmd.extend([
                "-i", in_tmp,
                "-c:v", "libx264",
                "-preset", "ultrafast",
                "-crf", "18",
                "-c:a", "aac",
                "-b:a", "192k",
                "-map_metadata", "-1",
                "-fflags", "+bitexact",
                "-flags:v", "+bitexact",
                "-flags:a", "+bitexact",
                "-metadata", "make=Apple",
                "-metadata", "model=iPhone 16 Pro",
                "-metadata:s:v", "handler_name=Core Media Video",
                "-metadata:s:a", "handler_name=Core Media Audio",
                "-brand", "mp42",
                "-movflags", "+faststart",
                out_tmp
            ])
            res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=NO_WINDOW)
            if res.returncode == 0 and os.path.exists(out_tmp):
                file_size = os.path.getsize(out_tmp)
                self.send_response(200)
                self.send_header('Content-Type', 'video/mp4')
                self.send_header('Content-Length', str(file_size))
                self.send_header('Content-Disposition', 'attachment; filename="clipe_cortado.mp4"')
                self.send_cors_headers()
                self.end_headers()
                with open(out_tmp, "rb") as f:
                    while True:
                        chunk = f.read(65536)
                        if not chunk: break
                        self.wfile.write(chunk)
                try:
                    if os.path.exists(in_tmp): os.remove(in_tmp)
                    if os.path.exists(out_tmp): os.remove(out_tmp)
                except Exception: pass
                return
            else:
                err_msg = res.stderr.decode('utf-8', errors='ignore')[-300:]
                self.send_json({"error": f"Falha no corte do clipe: {err_msg}"}, code=500)
                return

        # 0.5 GHOST STUDIO FX EDITOR: RENDERIZAR TIMELINE COMPLETA (CONCAT + MISTURA DE ÁUDIO + FX)
        if parsed.path in ('/render_timeline', '/api/editor/render_timeline'):
            content_length = int(self.headers.get('Content-Length', 0))
            if content_length == 0:
                self.send_json({"error": "Nenhum dado enviado"}, code=400)
                return

            body_bytes = self.rfile.read(content_length)
            
            try:
                project = json.loads(body_bytes.decode('utf-8'))
            except Exception:
                project = {}

            clips_data = project.get('clips', [])
            audio_b64 = project.get('audio_b64', '')
            options = project.get('options', {})
            aspect_ratio = options.get('aspect_ratio', '9:16')
            fps60 = options.get('fps60', False)
            upscale4k = options.get('upscale4k', False)
            musa_glow = options.get('musa_glow', False)

            if fps60 and not local_interpolation_allowed():
                self.send_json({
                    "code": 403,
                    "status": "plan_required",
                    "required_plan": "PRO",
                    "error": "⚡ A interpolação 60 FPS local está incluída nos planos Pro, Agency e Master. Faça upgrade para liberar."
                }, code=403)
                return

            target_w, target_h = (1080, 1920) if aspect_ratio == '9:16' else ((1920, 1080) if aspect_ratio == '16:9' else (1080, 1080))
            if upscale4k:
                target_w, target_h = (target_w * 2, target_h * 2)

            tmp_dir = tempfile.mkdtemp(prefix="ghost_proj_")
            clip_files = []

            ffmpeg_bin = find_binary("ffmpeg")

            for idx, c in enumerate(clips_data):
                c_b64 = c.get('data_b64', '')
                if not c_b64: continue
                c_path = os.path.join(tmp_dir, f"clip_{idx}.mp4")
                with open(c_path, "wb") as cf:
                    cf.write(base64.b64decode(c_b64.split(',')[-1]))
                
                c_start = float(c.get('start', 0) or 0)
                c_end = float(c.get('end', 0) or 0)
                if c_start > 0 or c_end > 0:
                    c_trimmed = os.path.join(tmp_dir, f"clip_trim_{idx}.mp4")
                    t_cmd = [ffmpeg_bin, "-y", "-ss", str(c_start)]
                    if c_end > c_start: t_cmd.extend(["-to", str(c_end)])
                    t_cmd.extend(["-i", c_path, "-c:v", "libx264", "-preset", "ultrafast", "-crf", "18", "-c:a", "aac", c_trimmed])
                    subprocess.run(t_cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=NO_WINDOW)
                    if os.path.exists(c_trimmed):
                        c_path = c_trimmed

                clip_files.append(c_path)

            if not clip_files:
                self.send_json({"error": "Nenhum clipe válido encontrado no projeto"}, code=400)
                return

            out_render = os.path.join(tmp_dir, "render_final.mp4")

            # Monta concat filter_complex
            ffmpeg_inputs = []
            filter_parts = []
            for idx, cf in enumerate(clip_files):
                ffmpeg_inputs.extend(["-i", cf])
                filter_parts.append(
                    f"[{idx}:v]scale={target_w}:{target_h}:force_original_aspect_ratio=decrease,pad={target_w}:{target_h}:(ow-iw)/2:(oh-ih)/2,setsar=1[v{idx}];"
                )

            concat_v_ins = "".join(f"[v{i}]" for i in range(len(clip_files)))
            concat_a_ins = "".join(f"[{i}:a]" for i in range(len(clip_files)))
            filter_parts.append(f"{concat_v_ins}{concat_a_ins}concat=n={len(clip_files)}:v=1:a=1[outv_raw][outa_raw];")

            post_v_filters = []
            if fps60:
                post_v_filters.append("minterpolate=fps=60:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1")
            if upscale4k:
                post_v_filters.append("unsharp=5:5:1.1:5:5:0.0")
            # Shaders Ghost Studio FX (24 Efeitos Cinematográficos)
            fx_shaders = {
                # Musa / Pele
                'musa_glow': "eq=contrast=1.04:saturation=1.14:gamma=1.02",
                'peachy_skin': "eq=contrast=1.04:saturation=1.12:brightness=0.03,colorbalance=rs=.08:gs=.02:bs=-.04",
                'korean_porcelain': "eq=contrast=1.05:saturation=0.95:brightness=0.06,unsharp=5:5:0.8",
                'summer_bronze': "colorbalance=rs=.12:gs=.04:bs=-.1,eq=contrast=1.1:saturation=1.22",
                'ring_light': "eq=contrast=1.08:brightness=0.07:saturation=1.06,unsharp=5:5:1.0",
                'soft_glamour': "gblur=sigma=0.6,eq=contrast=1.03:brightness=0.03:saturation=1.08",
                # Cinema & Analógico
                'cinema_teal': "eq=contrast=1.12:saturation=1.28,colorbalance=rs=.1:gs=-.05:bs=-.1:rm=-.1:gm=.05:bm=.1",
                'vintage_90s': "colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131,eq=contrast=1.05:gamma=1.05",
                'noir_bw': "hue=s=0,eq=contrast=1.35:brightness=-0.04",
                'kodak_portra': "colorbalance=rs=.06:gs=.02:bs=-.04:rm=.04:gm=.02:bm=-.02,eq=contrast=1.06:saturation=1.12",
                'fuji_chrome': "eq=contrast=1.2:saturation=1.28,colorbalance=rs=-.04:gs=.05:bs=.08",
                'moody_wood': "eq=contrast=1.14:saturation=0.82:brightness=-0.03,colorbalance=rs=.08:gs=.04:bs=-.08",
                # Viral / Social
                'flash_vip': "eq=contrast=1.2:brightness=0.08:saturation=1.15,unsharp=5:5:1.2",
                'vivid_pop': "eq=contrast=1.15:saturation=1.75",
                'cyber_neon': "eq=contrast=1.18:saturation=1.9,hue=h=15",
                'sunset_hour': "colorbalance=rs=.15:gs=.04:bs=-.12,eq=contrast=1.08:saturation=1.35",
                'vaporwave': "hue=h=140,eq=contrast=1.12:saturation=1.5",
                'shimmer_diamond': "eq=contrast=1.22:brightness=0.06:saturation=1.1,unsharp=5:5:1.3",
                # Atmosfera & Mood
                'soft_dream': "gblur=sigma=1.2,eq=contrast=1.08:saturation=1.1:brightness=0.05",
                'candlelight': "colorbalance=rs=.18:gs=.06:bs=-.15,eq=contrast=1.12:saturation=1.3",
                'nordic_blue': "colorbalance=rs=-.08:gs=.02:bs=.15,eq=contrast=1.1:saturation=0.88",
                'grain_16mm': "noise=alls=15:allf=t+u,eq=contrast=1.15:brightness=-0.02",
                'anamorphic_flare': "eq=contrast=1.2:brightness=0.04:saturation=1.16,unsharp=7:7:1.2",
                'nightclub_pulse': "eq=contrast=1.3:saturation=1.6,hue=h=10"
            }
            effect = options.get('effect', '')
            if effect in fx_shaders:
                post_v_filters.append(fx_shaders[effect])
            elif musa_glow or effect == 'musa_glow':
                post_v_filters.append(fx_shaders['musa_glow'])

            if post_v_filters:
                filter_parts.append(f"[outv_raw]{','.join(post_v_filters)}[outv]")
                final_v_map = "[outv]"
            else:
                final_v_map = "[outv_raw]"

            ext_audio_idx = None
            if audio_b64:
                ext_audio_path = os.path.join(tmp_dir, "extra_audio.mp3")
                with open(ext_audio_path, "wb") as af:
                    af.write(base64.b64decode(audio_b64.split(',')[-1]))
                ext_audio_idx = len(clip_files)
                ffmpeg_inputs.extend(["-i", ext_audio_path])
                final_a_map = f"[{ext_audio_idx}:a]"
            else:
                final_a_map = "[outa_raw]"

            final_filter = "".join(filter_parts)

            render_cmd = [
                ffmpeg_bin, "-y",
                *ffmpeg_inputs,
                "-filter_complex", final_filter,
                "-map", final_v_map,
                "-map", final_a_map,
                "-c:v", "libx264",
                "-preset", "ultrafast",
                "-crf", "18",
                "-c:a", "aac",
                "-b:a", "192k",
                "-map_metadata", "-1",
                "-fflags", "+bitexact",
                "-flags:v", "+bitexact",
                "-flags:a", "+bitexact",
                "-metadata", "make=Apple",
                "-metadata", "model=iPhone 16 Pro",
                "-metadata", "software=18.1",
                "-metadata:s:v", "handler_name=Core Media Video",
                "-metadata:s:a", "handler_name=Core Media Audio",
                "-brand", "mp42",
                "-movflags", "+faststart",
                out_render
            ]

            res = subprocess.run(render_cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=NO_WINDOW)
            if res.returncode == 0 and os.path.exists(out_render):
                file_size = os.path.getsize(out_render)
                self.send_response(200)
                self.send_header('Content-Type', 'video/mp4')
                self.send_header('Content-Length', str(file_size))
                self.send_header('Content-Disposition', 'attachment; filename="ghost_studio_render.mp4"')
                self.send_cors_headers()
                self.end_headers()
                with open(out_render, "rb") as f:
                    while True:
                        chunk = f.read(65536)
                        if not chunk: break
                        self.wfile.write(chunk)
                try:
                    shutil.rmtree(tmp_dir, ignore_errors=True)
                except Exception: pass
                return
            else:
                err_msg = res.stderr.decode('utf-8', errors='ignore')[-400:]
                self.send_json({"error": f"Falha na renderização da timeline: {err_msg}"}, code=500)
                return

        # STORE: INSTALAR APK ENVIADO PELO CLIENTE
        # Fica antes do parse_body porque APK é binário, não JSON.
        if parsed.path == '/api/phone/install_apk':
            if not auth_guard.is_active:
                self.send_json({
                    "code": 403,
                    "error": "🔒 Ative sua licença para instalar APKs no GhostPhone."
                }, code=403)
                return
            content_length = int(self.headers.get('Content-Length', 0))
            if content_length <= 0:
                self.send_json({"code": 1, "error": "empty_apk", "message": "Nenhum APK enviado."}, code=400)
                return
            if content_length > 300 * 1024 * 1024:
                self.send_json({"code": 1, "error": "apk_too_large", "message": "APK maior que 300 MB."}, code=413)
                return
            serial = get_connected_device_serial()
            if not serial:
                self.send_json({
                    "code": 1,
                    "error": "no_device",
                    "message": "Abra o GhostPhone primeiro para instalar o APK."
                }, code=409)
                return
            temp_apk = tmp_path(".apk")
            try:
                with open(temp_apk, "wb") as f:
                    remaining = content_length
                    while remaining > 0:
                        chunk = self.rfile.read(min(remaining, 1024 * 1024))
                        if not chunk:
                            break
                        f.write(chunk)
                        remaining -= len(chunk)
                with open(temp_apk, "rb") as f:
                    magic = f.read(2)
                if magic != b"PK":
                    self.send_json({"code": 1, "error": "invalid_apk", "message": "Arquivo não parece ser um APK válido."}, code=400)
                    return
                result = install_apk_file(temp_apk, serial)
                self.send_json({
                    "code": 0 if result.get("success") else 1,
                    "success": bool(result.get("success")),
                    "message": result.get("message") or "APK processado.",
                    "error": result.get("error")
                }, code=200 if result.get("success") else 500)
                return
            finally:
                try:
                    if os.path.exists(temp_apk):
                        os.remove(temp_apk)
                except Exception:
                    pass

        body = self.parse_body()

        # AUTH GUARD ACTIVATE (/api/auth/activate)
        if parsed.path == '/api/auth/activate':
            key = body.get('key', '')
            email = body.get('email', 'cliente@ghostlens.ai')
            res = auth_guard.activate_license(key, email)
            status_code = 200 if res.get('success') else 400
            self.send_json({"code": 0 if res.get('success') else 1, "result": res, "auth": auth_guard.get_status()}, code=status_code)
            return

        # AUTH GUARD GENERATE TOKEN (ADMIN MASTER)
        if parsed.path == '/api/auth/generate_token':
            if not self.require_admin():
                return
            email = body.get('email', 'cliente@ghostlens.ai')
            plan = body.get('plan', 'PRO')
            days = body.get('days', 30)
            target_hwid = body.get('hwid')
            token_rec = auth_guard.generate_token(email=email, plan=plan, days=days, target_hwid=target_hwid)
            self.send_json({"code": 0, "token": token_rec})
            return

        # GUARDA DE SEGURANÇA ANTIPIRATARIA (GHOSTPHONE HWID LOCK)
        if (
            parsed.path.startswith('/api/phone/')
            or parsed.path.startswith('/api/env/')
            or parsed.path == '/launch'
        ) and not auth_guard.is_active:
            self.send_json({
                "code": 403,
                "error": "🔒 ACESSO BLOQUEADO: Máquina não autorizada ou assinatura pendente.",
                "hwid": auth_guard.hwid,
                "status": "unauthorized"
            }, code=403)
            return

        # STORE: INSTALAR AURORA STORE (APK OFICIAL DO F-DROID)
        if parsed.path == '/api/phone/install_aurora':
            serial = get_connected_device_serial()
            if not serial:
                self.send_json({
                    "code": 1,
                    "error": "no_device",
                    "message": "Abra o GhostPhone primeiro para instalar a Aurora Store."
                }, code=409)
                return
            ok, message = ensure_aurora_store_installed(serial)
            self.send_json({
                "code": 0 if ok else 1,
                "success": ok,
                "message": message,
                "package": AURORA_STORE_PACKAGE
            }, code=200 if ok else 500)
            return

        # 1. START PROFILE (/api/env/start ou /launch)
        if parsed.path in ('/api/env/start', '/launch'):
            musa = body.get('musa') or body.get('envId') or 'luana'
            proxy = body.get('proxy', '')
            device = body.get('device', 'iphone16promax')
            ios = body.get('ios', '18_2')
            app = body.get('app', 'instagram')
            default_url = 'https://www.tiktok.com/' if app == 'tiktok' else 'https://www.instagram.com/'
            target_url = body.get('url', default_url)

            script_path = resolve_project_script('launch_isolated_musa.sh')
            if not script_path:
                self.send_json({
                    "code": 1,
                    "error": "launch_isolated_musa.sh não encontrado nesta instalação."
                }, code=501)
                return
            subprocess.Popen(['bash', script_path, musa, proxy, device, ios, '', target_url], creationflags=NO_WINDOW)

            self.send_json({
                "code": 0,
                "msg": "success",
                "data": {
                    "musa": musa,
                    "device": device,
                    "app": app,
                    "url": target_url,
                    "status": "launching"
                }
            })

        # 2. STOP PROFILE (/api/env/stop ou /stop)
        elif parsed.path in ('/api/env/stop', '/stop'):
            musa = body.get('musa') or body.get('envId') or ''
            stopped = False
            if musa:
                status, pid = get_profile_status(musa)
                if pid:
                    try:
                        os.kill(pid, signal.SIGTERM)
                        stopped = True
                    except Exception:
                        pass

            self.send_json({
                "code": 0,
                "msg": "success",
                "data": {
                    "musa": musa,
                    "stopped": stopped
                }
            })

        # 3. CFXTE PROFILE (/api/env/create)
        elif parsed.path == '/api/env/create':
            musa = body.get('musa') or body.get('name') or 'nova_musa'
            safe_name = "".join(c for c in musa.lower() if c.isalnum() or c in ('_', '-'))
            p_dir = os.path.join(PERFIS_DIR, safe_name)

            # Gera extensão stealth de imediato (quando o gerador está instalado)
            gen_script = resolve_project_script('gerador_stealth_extension.py')
            if not gen_script:
                self.send_json({
                    "code": 1,
                    "error": "gerador_stealth_extension.py não encontrado nesta instalação."
                }, code=501)
                return

            os.makedirs(p_dir, exist_ok=True)
            subprocess.run([sys.executable, gen_script, p_dir, safe_name], check=False, creationflags=NO_WINDOW)

            self.send_json({
                "code": 0,
                "msg": "success",
                "data": {
                    "musa": safe_name,
                    "path": p_dir
                }
            })

        # 4. GHOSTPHONE API: INPUT (TOUCH / SWIPE / KEYS / TEXT - NON-BLOCKING)
        elif parsed.path == '/api/phone/input':
            action = body.get('action')
            if action == 'tap':
                x = int(body.get('x', 0))
                y = int(body.get('y', 0))
                run_adb_async(['shell', 'input', 'tap', str(x), str(y)])
            elif action == 'swipe':
                x1 = int(body.get('x1', 0))
                y1 = int(body.get('y1', 0))
                x2 = int(body.get('x2', 0))
                y2 = int(body.get('y2', 0))
                duration = int(body.get('duration', 200))
                run_adb_async(['shell', 'input', 'swipe', str(x1), str(y1), str(x2), str(y2), str(duration)])
            elif action == 'key':
                keycode = body.get('keycode', 'KEYCODE_BACK')
                run_adb_async(['shell', 'input', 'keyevent', str(keycode)])
            elif action == 'text':
                raw_text = str(body.get('text', ''))
                b64 = base64.b64encode(raw_text.encode('utf-8')).decode('utf-8')
                run_adb_async(['shell', 'am', 'broadcast', '-a', 'ADB_INPUT_B64', '--es', 'msg', b64])

            self.send_json({"code": 0, "status": "ok", "action": action})

        # 5. GHOSTPHONE API: ROTATE IP (MODO AVIÃO 4G)
        elif parsed.path == '/api/phone/rotate_ip':
            run_adb_async(['shell', 'cmd', 'connectivity', 'airplane-mode', 'enable'])
            time.sleep(1.2)
            run_adb_async(['shell', 'cmd', 'connectivity', 'airplane-mode', 'disable'])
            self.send_json({"code": 0, "status": "ip_rotated", "carrier": "Vivo 4G"})

        # 6. GHOSTPHONE API: UPLOAD MEDIA TO /sdcard/DCIM/Camera
        elif parsed.path == '/api/phone/upload_media':
            filename = body.get('filename', f'photo_{int(time.time())}.jpg')
            clean_name = os.path.basename(filename)
            b64_data = body.get('data', '')
            if b64_data:
                file_bytes = base64.b64decode(b64_data)
                upload_path = os.path.join('/tmp', clean_name)
                with open(upload_path, 'wb') as f:
                    f.write(file_bytes)
                
                ext = os.path.splitext(clean_name)[1].lower()
                mime = 'image/png' if ext == '.png' else ('video/mp4' if ext == '.mp4' else 'image/jpeg')
                
                # 1. Registra no MediaStore (evita is_pending=1 do Scoped Storage no Android 11)
                run_adb(['shell', 'content', 'insert', '--uri', 'content://media/external/images/media',
                         '--bind', f'_display_name:s:{clean_name}',
                         '--bind', f'mime_type:s:{mime}',
                         '--bind', 'relative_path:s:DCIM/Camera/'])
                
                # 2. Envia arquivo para a galeria
                target_device_path = f'/storage/emulated/0/DCIM/Camera/{clean_name}'
                run_adb(['push', upload_path, target_device_path])
                
                # 3. Dispara MediaScanner para indexação em tempo real
                run_adb_async(['shell', 'am', 'broadcast', '-a', 'android.intent.action.MEDIA_SCANNER_SCAN_FILE', '-d', f'file://{target_device_path}'])
                
                self.send_json({"code": 0, "status": "uploaded", "path": target_device_path})
            else:
                self.send_json({"code": 1, "error": "No data provided"}, code=400)

        # 6.3 GHOSTPHONE API: EXCLUIR ARQUIVO DA DCIM/Camera
        elif parsed.path == '/api/phone/dcim_delete':
            name = str(body.get('name', '')).strip()
            if not re.fullmatch(r'[A-Za-z0-9._-]+', name):
                self.send_json({"code": 1, "error": "invalid_filename"}, code=400)
                return
            target_device_path = f'/storage/emulated/0/DCIM/Camera/{name}'
            run_adb(['shell', 'rm', '-f', target_device_path])
            run_adb(['shell', 'content', 'delete', '--uri', 'content://media/external/images/media', '--where', f"_display_name='{name}'"])
            run_adb_async(['shell', 'am', 'broadcast', '-a', 'android.intent.action.MEDIA_SCANNER_SCAN_FILE', '-d', f'file://{target_device_path}'])
            self.send_json({"code": 0, "status": "deleted", "name": name})

        # 6. GHOSTPHONE API: LAUNCH APP
        elif parsed.path == '/api/phone/launch_app':
            pkg = body.get('package', 'com.instagram.android')
            run_adb_async(['shell', 'monkey', '-p', pkg, '1'])
            self.send_json({"code": 0, "status": "launched", "package": pkg})

        # 7. GHOSTPHONE API: LAUNCH SCRCPY NATIVE (60 FPS METAL ULTRA FLUIDO - TELA SOLTA)
        elif parsed.path == '/api/phone/launch_native':
            musa = body.get('musa', 'Leninha')
            pkg = body.get('package', None)

            # 1. Detecta ou inicia automaticamente o GhostPhone™ Engine (ghostphone_musa)
            device_serial = get_connected_device_serial()
            if not device_serial:
                print(f"📱 Nenhum aparelho ativo via ADB. Iniciando GhostPhone™ Engine para [{musa}]...")
                device_serial = boot_ghostphone_emulator("ghostphone_musa")

            if not device_serial:
                print("⚠️ Nenhum aparelho Android detectado via ADB após tentativa de boot.")
                error_msg = LAST_BOOT_ERROR or "Não foi possível conectar ao GhostPhone. Aguarde o boot ou execute o instalador novamente."
                self.send_json({
                    "error": error_msg,
                    "code": 404,
                    "action": "run_android_setup"
                }, code=404)
                return

            # Acorda app no Android (se pkg fornecido explicitamente)
            if pkg:
                run_adb_async(['-s', device_serial, 'shell', 'monkey', '-p', pkg, '1'])
            else:
                # Apenas acorda a tela do Android
                run_adb_async(['-s', device_serial, 'shell', 'input', 'keyevent', '224'])

            # Verifica se scrcpy já está rodando
            if not is_scrcpy_running():
                scrcpy_bin = get_scrcpy_bin()
                if not os.path.isabs(scrcpy_bin) and not shutil.which(scrcpy_bin):
                    ensure_windows_scrcpy()
                    scrcpy_bin = get_scrcpy_bin()

                cmd = [scrcpy_bin]
                cmd += ['-s', device_serial]
                cmd += [
                    '--window-title', f'GhostPhone™ • {musa}',
                    '--always-on-top',
                    '--stay-awake',
                    '--window-width', '440'
                ]
                print(f"🚀 Iniciando Scrcpy no GhostPhone [{device_serial}]: {' '.join(cmd)}")
                try:
                    proc = subprocess.Popen(cmd, creationflags=NO_WINDOW)
                except FileNotFoundError as fnf:
                    print(f"❌ Scrcpy não encontrado: {fnf}")
                    self.send_json({"error": "Binário do Scrcpy não encontrado na máquina.", "detail": str(fnf)}, code=500)
                    return
                except Exception as ex:
                    print(f"❌ Erro ao iniciar Scrcpy: {ex}")
                    self.send_json({"error": f"Erro ao abrir janela do celular: {ex}"}, code=500)
                    return

            self.send_json({"code": 0, "status": "native_window_launched", "musa": musa, "device": device_serial})

        else:
            self.send_json({"error": "Endpoint não encontrado"}, code=404)

def main():
    try:
        server = HTTPServer(('127.0.0.1', PORT), GhostBridgeHandler)
        print(f"============================================================")
        print(f"🚀 GhostLens Stealth Bridge 2.0 ATIVO na porta {PORT}!")
        print(f"📁 Diretório de Perfis: {PERFIS_DIR}")
        print(f"⚡ Endpoints: /status | /api/env/list | /api/phone/specs")
        print(f"🔑 Admin token: {ADMIN_TOKEN_FILE} (ou GHOSTLENS_ADMIN_TOKEN)")
        print(f"============================================================")
        print("Mantenha esta janela aberta enquanto utiliza o GhostLens.")
        server.serve_forever()
    except OSError as e:
        if "Address already in use" in str(e) or getattr(e, 'errno', None) == 48 or getattr(e, 'winerror', None) == 10048:
            print(f"\n[!] AVISO: O servidor ponte GhostLens JÁ ESTÁ RODANDO na porta {PORT}!")
            print("[✓] Você já pode usar o GhostLens Studio normalmente no navegador.")
        else:
            print(f"\n❌ Erro de inicialização de rede: {e}", file=sys.stderr)
        try:
            if sys.stdin and sys.stdin.isatty():
                input("\nPressione ENTER para fechar...")
        except Exception:
            pass
    except KeyboardInterrupt:
        print("\n[✓] Servidor GhostLens encerrado pelo usuário.")
    except Exception as e:
        print(f"\n❌ Erro inesperado no servidor ponte: {e}", file=sys.stderr)
        try:
            if sys.stdin and sys.stdin.isatty():
                input("\nPressione ENTER para fechar...")
        except Exception:
            pass

if __name__ == '__main__':
    main()


