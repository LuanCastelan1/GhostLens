#!/usr/bin/env python3
"""GhostAgent task runner for one GhostPhone Android node (Instagram only).

Contract (stdin JSON when --task-json - , or --task-file PATH):
  {
    "task_id": "uuid-or-stable-id",
    "kind": "warmup_day|engagement_likes|engagement_interest|account_status|certificate|comments_reply",
    "confirm": true,                # mandatory: without it nothing is touched
    "handle": "perfil",             # expected Instagram handle, verified on screen when possible
    "params": { ... kind specific, clamped here again ... }
  }

Safety rules baked in:
  - No --confirm flag AND task.confirm != true  -> dry-run plan only, zero adb.
  - Allowlisted kinds only; quantities, intervals and session time are clamped.
  - Login / challenge / permission screens abort as "blocked", never bypassed.
  - account_status never defaults to "ok": unreadable screen = "unknown".
  - Idempotency: a finished task_id in the state dir returns the cached
    result without touching the account again.
  - Never posts, never sends DM, never follows unless params.follow_handles
    lists explicit handles (warmup only, capped).

Output: one JSON object on stdout:
  {task_id, kind, outcome: done|partial|blocked|failed|dry_run,
   completed: bool, counts: {...}, account_status: ok|alert|shadow|unknown|null,
   note, steps: [...], screenshot_b64: "..."|null, finished_at}
"""
import argparse
import base64
import json
import os
import random
import re
import subprocess
import sys
import time
import unicodedata
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path

APP = "com.instagram.android"
WINDOW = "/data/local/tmp/ghostagent-task.xml"
KINDS = {
    "warmup_day", "engagement_likes", "engagement_interest",
    "account_status", "certificate", "comments_reply",
}
CAPS = {
    "likes": 30, "interest": 10, "comments": 12, "follows": 5,
    "session_seconds": 1800, "interval_min": 15, "interval_max": 300,
}
# Warmup ceilings per protocol day index (0-based), mirroring the Pilot UI:
# day 1 browse only, day 2 up to 4 likes, then progressive. Interest only
# from day 2 (index 1) onward, comments never during warmup.
WARM_LIKES = [0, 4, 6, 8, 10, 12, 14, 14, 16, 16, 18, 18, 18, 18]
WARM_INTEREST = [0, 2, 2, 3, 3, 4, 4, 4, 5, 5, 5, 5, 5, 5]
WARM_FOLLOWS = [5, 3, 3, 3, 3, 2, 2, 2, 2, 2, 2, 2, 2, 2]

BLOCKED_MARKERS = (
    "entrar", "log in", "login", "esqueceu a senha", "forgot password",
    "confirmar que é você", "confirm it's you", "atividade suspeita",
    "suspicious", "verificação de segurança", "security check",
    "sua conta foi desativada", "account has been disabled",
    "tentamos confirmar", "challenge",
)
SHADOW_MARKERS = (
    "conteúdo removido", "content removed", "não pode ser recomendado",
    "can't be recommended", "cannot be recommended", "restrições na conta",
    "account restrictions", "shadowban", "alcance limitado",
)
ALERT_MARKERS = (
    "aviso", "warning", "violação", "violation", "diretrizes da comunidade",
    "community guidelines", "recurso", "appeal", "limitado", "limited",
)
OK_MARKERS = (
    "sem violações", "no violations", "tudo certo", "sem restrições",
    "no restrictions", "conta em dia", "status do perfil", "account status",
)


def clamp_int(value, low, high, default):
    try:
        value = int(value)
    except (TypeError, ValueError):
        return default
    return max(low, min(high, value))


def norm(text):
    text = unicodedata.normalize("NFD", str(text or "").casefold())
    return "".join(c for c in text if not unicodedata.combining(c))


def classify_status(texts):
    """ok only on positive evidence; alert/shadow on markers; else unknown."""
    blob = norm(" | ".join(texts))
    if any(norm(m) in blob for m in SHADOW_MARKERS):
        return "shadow"
    if any(norm(m) in blob for m in ALERT_MARKERS):
        return "alert"
    if any(norm(m) in blob for m in OK_MARKERS):
        return "ok"
    return "unknown"


def sanitize_task(raw):
    if not isinstance(raw, dict):
        raise ValueError("tarefa inválida")
    kind = raw.get("kind")
    if kind not in KINDS:
        raise ValueError("tipo de tarefa não permitido")
    task_id = str(raw.get("task_id") or "")
    if not re.fullmatch(r"[A-Za-z0-9_-]{8,80}", task_id):
        raise ValueError("task_id inválido")
    handle = str(raw.get("handle") or "").strip().lstrip("@").lower()
    if handle and not re.fullmatch(r"[a-z0-9._]{1,30}", handle):
        raise ValueError("perfil inválido")
    p = raw.get("params") if isinstance(raw.get("params"), dict) else {}
    params = {}
    if kind == "warmup_day":
        day = clamp_int(p.get("warm_day"), 0, 13, 0)
        params = {
            "warm_day": day,
            "duration_days": clamp_int(p.get("duration_days"), 1, 14, 7),
            "session_seconds": clamp_int(p.get("session_seconds"), 60, 900, 300),
            "likes": clamp_int(p.get("likes"), 0, WARM_LIKES[day], WARM_LIKES[day]),
            "interest": clamp_int(p.get("interest"), 0, WARM_INTEREST[day], WARM_INTEREST[day]),
            "follow_handles": [
                h for h in (str(x).strip().lstrip("@").lower() for x in (p.get("follow_handles") or []))
                if re.fullmatch(r"[a-z0-9._]{1,30}", h)
            ][: min(CAPS["follows"], WARM_FOLLOWS[day])],
        }
    elif kind == "engagement_likes":
        params = {"qty": clamp_int(p.get("qty"), 1, CAPS["likes"], 10),
                  "session_seconds": clamp_int(p.get("session_seconds"), 60, 900, 600)}
    elif kind == "engagement_interest":
        params = {"qty": clamp_int(p.get("qty"), 1, CAPS["interest"], 3),
                  "session_seconds": clamp_int(p.get("session_seconds"), 60, 900, 600)}
    elif kind == "comments_reply":
        if p.get("warm_sealed") is not True:
            raise ValueError("comentários só depois do selo de aquecimento")
        replies = [str(r).strip()[:280] for r in (p.get("replies") or []) if str(r).strip()]
        qty = clamp_int(p.get("qty"), 1, CAPS["comments"], 1)
        if not replies:
            raise ValueError("respostas de comentário ausentes")
        params = {
            "qty": min(qty, len(replies)), "replies": replies[:CAPS["comments"]],
            "warm_sealed": True,
            "interval_min": clamp_int(p.get("interval_min"), CAPS["interval_min"], CAPS["interval_max"], 45),
            "interval_max": clamp_int(p.get("interval_max"), CAPS["interval_min"], CAPS["interval_max"], 180),
            "session_seconds": clamp_int(p.get("session_seconds"), 120, CAPS["session_seconds"], 1500),
        }
        if params["interval_max"] < params["interval_min"]:
            params["interval_max"] = params["interval_min"]
    return {"task_id": task_id, "kind": kind, "confirm": raw.get("confirm") is True,
            "handle": handle, "params": params}


class Device:
    def __init__(self, address, adb_port):
        self.address = address
        self.adb = ["adb"] + (["-P", str(adb_port)] if adb_port else []) + ["-s", address]
        self.steps = []

    def run(self, *args, timeout=20, binary=False):
        return subprocess.check_output(
            [*self.adb, *args], timeout=timeout, text=not binary)

    def shell(self, *args, timeout=20):
        import shlex
        return self.run("shell", shlex.join([str(a) for a in args]), timeout=timeout)

    def snapshot(self):
        out = self.run("shell", f"uiautomator dump --compressed {WINDOW} >/dev/null && cat {WINDOW}",
                       timeout=25)
        return list(ET.fromstring(out).iter("node"))

    def texts(self, nodes):
        return [n.get("text") or n.get("content-desc") or "" for n in nodes
                if (n.get("text") or n.get("content-desc"))]

    def find(self, nodes, *, text=None, desc=None, resource=None, contains=False):
        hits = []
        for n in nodes:
            if n.get("package") not in (APP, ""):
                continue
            if resource and n.get("resource-id") != f"{APP}:id/{resource}":
                continue
            if text is not None:
                value = norm(n.get("text"))
                if (norm(text) in value) if contains else (value != norm(text)):
                    continue
            if desc is not None:
                value = norm(n.get("content-desc"))
                if (norm(desc) in value) if contains else (value != norm(desc)):
                    continue
            hits.append(n)
        return hits

    def tap(self, node):
        bounds = [int(v) for v in re.findall(r"\d+", node.get("bounds", ""))]
        if len(bounds) != 4 or node.get("enabled") == "false":
            raise RuntimeError("controle indisponível")
        x1, y1, x2, y2 = bounds
        self.shell("input", "tap", (x1 + x2) // 2, (y1 + y2) // 2, timeout=8)
        time.sleep(random.uniform(0.9, 1.8))

    def swipe_up(self):
        size = self.shell("wm", "size", timeout=8)
        m = re.findall(r"(\d+)x(\d+)", size)
        w, h = (int(m[-1][0]), int(m[-1][1])) if m else (720, 1280)
        self.shell("input", "swipe", w // 2, int(h * 0.78), w // 2, int(h * 0.32),
                   random.randint(280, 520), timeout=8)
        time.sleep(random.uniform(1.2, 2.6))

    def screenshot_b64(self, cap=1_800_000):
        try:
            png = self.run("exec-out", "screencap", "-p", timeout=15, binary=True)
        except Exception:
            return None
        if not png.startswith(b"\x89PNG") or len(png) > cap:
            return None
        return base64.b64encode(png).decode("ascii")

    def open_instagram(self):
        self.shell("am", "start", "-n", f"{APP}/com.instagram.mainactivity.InstagramMainActivity",
                   timeout=15)
        time.sleep(random.uniform(2.5, 4.0))
        self.steps.append("Instagram aberto no GhostPhone")

    def guard(self, nodes):
        blob = norm(" | ".join(self.texts(nodes)))
        if any("permissioncontroller" in (n.get("package") or "") for n in nodes):
            raise Blocked("O Android está pedindo uma permissão. Revise manualmente no GhostPhone.")
        for marker in BLOCKED_MARKERS:
            if norm(marker) in blob:
                raise Blocked("Tela de login ou verificação detectada. Nada foi executado; "
                              "resolva manualmente no GhostPhone.")
        return nodes

    def verify_handle(self, handle):
        """Best effort: profile tab must show the expected handle when given."""
        if not handle:
            return
        nodes = self.guard(self.snapshot())
        if any(norm(handle) == norm(t).lstrip("@") for t in self.texts(nodes)):
            self.steps.append(f"Perfil @{handle} confirmado na tela")
            return
        tab = self.find(nodes, resource="profile_tab") or self.find(nodes, desc="Perfil") \
            or self.find(nodes, desc="Profile")
        if not tab:
            raise Blocked("Não consegui confirmar qual conta está aberta. Nada foi executado.")
        self.tap(tab[0])
        nodes = self.guard(self.snapshot())
        if not any(norm(handle) == norm(t).lstrip("@") for t in self.texts(nodes)):
            raise Blocked(f"A conta aberta não é @{handle}. Nada foi executado.")
        self.steps.append(f"Perfil @{handle} confirmado na tela")


class Blocked(Exception):
    pass


def browse_likes(dev, qty, deadline):
    done = 0
    idle_rounds = 0
    while done < qty and time.monotonic() < deadline and idle_rounds < 14:
        nodes = dev.guard(dev.snapshot())
        likes = [n for n in dev.find(nodes, desc="Curtir") + dev.find(nodes, desc="Like")
                 if norm(n.get("content-desc")) in ("curtir", "like")]
        if likes:
            dev.tap(likes[0])
            done += 1
            idle_rounds = 0
            dev.steps.append(f"Curtida {done} de {qty}")
            time.sleep(random.uniform(4, 11))
        else:
            idle_rounds += 1
        dev.swipe_up()
        time.sleep(random.uniform(2, 6))
    return done


def browse_interest(dev, qty, deadline):
    done = 0
    idle_rounds = 0
    while done < qty and time.monotonic() < deadline and idle_rounds < 16:
        nodes = dev.guard(dev.snapshot())
        # Reels options: three-dot menu, then "Tenho interesse" / "Interested".
        menus = dev.find(nodes, desc="Mais opções") + dev.find(nodes, desc="More options") \
            + dev.find(nodes, desc="Opções", contains=True)
        tapped = False
        if menus:
            dev.tap(menus[0])
            nodes = dev.guard(dev.snapshot())
            option = dev.find(nodes, text="Tenho interesse") + dev.find(nodes, text="Interested") \
                + dev.find(nodes, text="Tenho interesse", contains=True)
            if option:
                dev.tap(option[0])
                done += 1
                tapped = True
                idle_rounds = 0
                dev.steps.append(f"Tenho interesse {done} de {qty}")
                time.sleep(random.uniform(5, 12))
            else:
                dev.shell("input", "keyevent", "KEYCODE_BACK", timeout=8)
                time.sleep(1.0)
        if not tapped:
            idle_rounds += 1
        dev.swipe_up()
        time.sleep(random.uniform(3, 8))
    return done


def follow_handles(dev, handles, deadline):
    done = []
    for handle in handles:
        if time.monotonic() >= deadline:
            break
        dev.shell("am", "start", "-a", "android.intent.action.VIEW",
                  "-d", f"https://www.instagram.com/{handle}/", timeout=15)
        time.sleep(random.uniform(2.5, 4.5))
        nodes = dev.guard(dev.snapshot())
        if not any(norm(handle) == norm(t).lstrip("@") for t in dev.texts(nodes)):
            dev.steps.append(f"@{handle} não confirmado na tela, seguir pulado")
            continue
        buttons = dev.find(nodes, text="Seguir") + dev.find(nodes, text="Follow")
        if buttons:
            dev.tap(buttons[0])
            done.append(handle)
            dev.steps.append(f"Seguiu @{handle}")
            time.sleep(random.uniform(6, 14))
        else:
            dev.steps.append(f"Botão Seguir não encontrado para @{handle}, pulado")
    return done


def open_profile(dev):
    nodes = dev.guard(dev.snapshot())
    tab = dev.find(nodes, resource="profile_tab") or dev.find(nodes, desc="Perfil") \
        or dev.find(nodes, desc="Profile")
    if tab:
        dev.tap(tab[0])
    return dev.guard(dev.snapshot())


def account_status(dev, want_screenshot=True):
    nodes = open_profile(dev)
    menu = dev.find(nodes, desc="Menu", contains=True) \
        or dev.find(nodes, desc="Configurações e atividade", contains=True) \
        or dev.find(nodes, desc="Settings and activity", contains=True)
    if not menu:
        return "unknown", "Menu do perfil não encontrado; status não verificado."
    dev.tap(menu[0])
    for _ in range(4):
        nodes = dev.guard(dev.snapshot())
        entry = dev.find(nodes, text="Status do perfil", contains=True) \
            or dev.find(nodes, text="Account status", contains=True) \
            or dev.find(nodes, text="Status da conta", contains=True)
        if entry:
            dev.tap(entry[0])
            time.sleep(random.uniform(1.5, 2.5))
            nodes = dev.guard(dev.snapshot())
            status = classify_status(dev.texts(nodes))
            dev.steps.append("Status do perfil aberto no GhostPhone")
            note = {
                "ok": "Status do perfil sem restrição, lido na tela do GhostPhone.",
                "alert": "Status do perfil com alerta, lido na tela do GhostPhone.",
                "shadow": "Status do perfil com restrição séria, lido na tela do GhostPhone.",
                "unknown": "Tela de status aberta, mas sem leitura conclusiva. Não vale como certificado.",
            }[status]
            return status, note
        dev.swipe_up()
    return "unknown", "Status do perfil não encontrado no menu; status não verificado."


def reply_comments(dev, params, deadline):
    nodes = open_profile(dev)
    # Open the most recent post in the profile grid.
    posts = [n for n in nodes if "media" in (n.get("resource-id") or "")
             or norm(n.get("content-desc")).startswith(("foto", "photo", "reel"))]
    if not posts:
        raise Blocked("Nenhuma publicação encontrada no perfil para ler comentários.")
    dev.tap(posts[0])
    nodes = dev.guard(dev.snapshot())
    comments_btn = dev.find(nodes, desc="Comentar", contains=True) \
        or dev.find(nodes, desc="Comment", contains=True) \
        or dev.find(nodes, text="Ver todos os comentários", contains=True) \
        or dev.find(nodes, text="View all comments", contains=True)
    if not comments_btn:
        raise Blocked("Botão de comentários não encontrado na publicação.")
    dev.tap(comments_btn[0])
    sent = []
    for reply in params["replies"][: params["qty"]]:
        if time.monotonic() >= deadline:
            break
        nodes = dev.guard(dev.snapshot())
        field = [n for n in nodes if n.get("class") == "android.widget.EditText"
                 and n.get("package") == APP]
        if not field:
            field = dev.find(nodes, text="Adicionar um comentário", contains=True) \
                or dev.find(nodes, text="Add a comment", contains=True)
        if not field:
            dev.steps.append("Campo de comentário não encontrado; parando sem enviar")
            break
        dev.tap(field[0])
        # adb input text is ASCII-oriented: transliterate accents, keep meaning.
        ascii_reply = unicodedata.normalize("NFKD", reply).encode("ascii", "ignore").decode()
        ascii_reply = re.sub(r"[^A-Za-z0-9 .,!?@#:_-]", "", ascii_reply).strip()
        if not ascii_reply:
            continue
        dev.shell("input", "text", ascii_reply.replace(" ", "%s"), timeout=15)
        time.sleep(random.uniform(1.0, 2.0))
        nodes = dev.guard(dev.snapshot())
        post = dev.find(nodes, text="Publicar") or dev.find(nodes, text="Post") \
            or dev.find(nodes, desc="Publicar", contains=True)
        if not post:
            dev.steps.append("Botão Publicar não encontrado; resposta não enviada")
            dev.shell("input", "keyevent", "KEYCODE_BACK", timeout=8)
            break
        dev.tap(post[0])
        time.sleep(random.uniform(2.0, 3.5))
        nodes = dev.guard(dev.snapshot())
        if any(norm(ascii_reply[:40]) in norm(t) for t in dev.texts(nodes)):
            sent.append(reply)
            dev.steps.append(f"Comentário respondido ({len(sent)})")
        else:
            dev.steps.append("Envio não confirmado na tela; não conto como respondido")
            break
        if len(sent) < params["qty"]:
            wait = random.uniform(params["interval_min"], params["interval_max"])
            if time.monotonic() + wait >= deadline:
                break
            time.sleep(wait)
    return sent


def execute(dev, task):
    kind, p = task["kind"], task["params"]
    counts, status, note = {}, None, ""
    dev.open_instagram()
    dev.guard(dev.snapshot())
    if kind in ("account_status", "certificate"):
        dev.verify_handle(task["handle"])
        status, note = account_status(dev)
        counts = {"checked": 1}
        completed = status in ("ok", "alert", "shadow")
        return counts, status, note, completed
    dev.verify_handle(task["handle"])
    if kind == "engagement_likes":
        deadline = time.monotonic() + p["session_seconds"]
        counts["likes"] = browse_likes(dev, p["qty"], deadline)
        note = f"{counts['likes']} de {p['qty']} curtidas executadas no GhostPhone."
        return counts, None, note, counts["likes"] >= p["qty"]
    if kind == "engagement_interest":
        deadline = time.monotonic() + p["session_seconds"]
        counts["interest"] = browse_interest(dev, p["qty"], deadline)
        note = f"{counts['interest']} de {p['qty']} Tenho interesse executados no GhostPhone."
        return counts, None, note, counts["interest"] >= p["qty"]
    if kind == "comments_reply":
        deadline = time.monotonic() + p["session_seconds"]
        sent = reply_comments(dev, p, deadline)
        counts["replies"] = len(sent)
        counts["reply_texts"] = sent
        note = f"{len(sent)} de {p['qty']} comentários respondidos no GhostPhone."
        return counts, None, note, len(sent) >= p["qty"]
    # warmup_day: one human session for the protocol day. Posting feed/story/
    # reel is content production (Pilot generation + preview flow), not this
    # runner; here we do browse/likes/interest/follows within day ceilings.
    deadline = time.monotonic() + p["session_seconds"]
    counts["likes"] = browse_likes(dev, p["likes"], deadline) if p["likes"] else 0
    counts["interest"] = browse_interest(dev, p["interest"], deadline) if p["interest"] else 0
    counts["follows"] = follow_handles(dev, p["follow_handles"], deadline) \
        if p["follow_handles"] else []
    while time.monotonic() < deadline:
        dev.swipe_up()
        time.sleep(random.uniform(4, 9))
    counts["warm_day"] = p["warm_day"]
    counts["browsed_seconds"] = p["session_seconds"]
    note = (f"Sessão do dia {p['warm_day'] + 1} executada no GhostPhone: "
            f"{counts['likes']} curtidas, {counts['interest']} Tenho interesse, "
            f"{len(counts['follows'])} contas seguidas.")
    if not p["follow_handles"] and WARM_FOLLOWS[p["warm_day"]]:
        note += " Seguir contas ficou pendente: nenhuma conta do nicho foi indicada."
    return counts, None, note, True


def state_path(state_dir, task_id):
    return Path(state_dir) / f"{task_id}.json"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--task-file")
    parser.add_argument("--device", default=os.environ.get("GHOSTAGENT_DEVICE", ""))
    parser.add_argument("--adb-port", type=int,
                        default=int(os.environ.get("GHOSTAGENT_ADB_PORT", "0")) or None)
    parser.add_argument("--state-dir",
                        default=os.environ.get("GHOSTAGENT_TASK_STATE", "/tmp/ghostagent-tasks"))
    parser.add_argument("--confirm", action="store_true",
                        help="obrigatório para tocar na conta; sem ele, só plano (dry-run)")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()

    if args.self_test:
        assert classify_status(["Status do perfil", "Sem violações"]) == "ok"
        assert classify_status(["Conteúdo removido"]) == "shadow"
        assert classify_status(["Tela qualquer"]) == "unknown"
        t = sanitize_task({"task_id": "selftest-1", "kind": "engagement_likes",
                           "confirm": True, "params": {"qty": 999}})
        assert t["params"]["qty"] == CAPS["likes"]
        try:
            sanitize_task({"task_id": "selftest-2", "kind": "comments_reply",
                           "confirm": True, "params": {"replies": ["oi"]}})
            raise AssertionError("comments sem selo deveria falhar")
        except ValueError:
            pass
        print(json.dumps({"self_test": "ok"}))
        return 0

    raw = Path(args.task_file).read_text() if args.task_file else sys.stdin.read()
    try:
        task = sanitize_task(json.loads(raw))
    except Exception as exc:
        print(json.dumps({"outcome": "failed", "completed": False,
                          "note": f"Tarefa recusada: {exc}"}))
        return 2

    base = {"task_id": task["task_id"], "kind": task["kind"]}
    if not (args.confirm and task["confirm"]):
        print(json.dumps({**base, "outcome": "dry_run", "completed": False,
                          "note": "Sem confirmação explícita nada foi executado na conta.",
                          "plan": task["params"]}))
        return 0

    Path(args.state_dir).mkdir(parents=True, exist_ok=True)
    cached = state_path(args.state_dir, task["task_id"])
    if cached.exists():
        result = json.loads(cached.read_text())
        result["idempotent_replay"] = True
        print(json.dumps(result))
        return 0
    if not args.device:
        print(json.dumps({**base, "outcome": "failed", "completed": False,
                          "note": "Android da persona não informado ao executor."}))
        return 2

    dev = Device(args.device, args.adb_port)
    try:
        counts, status, note, completed = execute(dev, task)
        outcome = "done" if completed else "partial"
    except Blocked as exc:
        counts, status, note, completed, outcome = {}, None, str(exc), False, "blocked"
    except Exception as exc:  # adb/uiautomator failures stay honest, no fake done
        counts, status, completed, outcome = {}, None, False, "failed"
        note = f"Execução interrompida no GhostPhone: {type(exc).__name__}. Confira a tela antes de repetir."
    result = {**base, "outcome": outcome, "completed": completed, "counts": counts,
              "account_status": status, "note": note, "steps": dev.steps[-40:],
              "screenshot_b64": dev.screenshot_b64(),
              "finished_at": datetime.now(timezone.utc).isoformat()}
    # Only terminal results are cached: blocked/failed may be retried with the
    # same idempotency key after a human fixes the screen.
    if outcome in ("done", "partial"):
        cached.write_text(json.dumps(result))
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
