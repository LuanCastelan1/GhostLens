#!/usr/bin/env python3
"""Pilot operator for one approved photo on the Leninha Android Cloud."""
import argparse
import json
import re
import shlex
import subprocess
import time
import tempfile
import xml.etree.ElementTree as ET

SSH_HOST = "root@204.168.235.202"
DEVICE = "127.0.0.1:5555"
APP = "com.instagram.android"
PROFILE = "leninhadaroca"
WINDOW = "/data/local/tmp/ghostagent-preview.xml"
SSH_SOCKET = None

CLIPBOARD_CLIENT = r"""
const text = Buffer.from(process.argv[1], 'utf8');
const packet = Buffer.alloc(6 + text.length);
packet[0] = 9;
packet.writeUInt32BE(text.length, 2);
text.copy(packet, 6);
const url = new URL('ws://127.0.0.1:18000/');
url.search = new URLSearchParams({ action: 'proxy-adb', remote: 'tcp:8886', udid: '127.0.0.1:5555' });
const ws = new WebSocket(url);
const limit = setTimeout(() => process.exit(2), 8000);
ws.addEventListener('error', () => process.exit(2));
ws.addEventListener('open', () => {
  ws.send(packet);
  setTimeout(() => { clearTimeout(limit); ws.close(); process.exit(0); }, 600);
});
"""


def adb(*args, text=True):
    command = ["adb", "-s", DEVICE, *args]
    return subprocess.check_output(
        ["ssh", "-S", SSH_SOCKET, "-o", "BatchMode=yes", "-o", "ConnectTimeout=5", SSH_HOST, shlex.join(command)],
        text=text, timeout=24,
    )


def shell(*args):
    return adb("shell", shlex.join(args))


def snapshot():
    command = f"uiautomator dump --compressed {WINDOW} >/dev/null && cat {WINDOW}"
    return list(ET.fromstring(adb("shell", command)).iter("node"))


def unique(nodes, *, resource=None, text=None, description=None):
    matches = [
        node for node in nodes if node.get("package") == APP
        and (resource is None or node.get("resource-id") == APP + ":id/" + resource)
        and (text is None or node.get("text") == text)
        and (description is None or node.get("content-desc") == description)
    ]
    return matches[0] if len(matches) == 1 else None


def wait_for(find, detail):
    for _ in range(5):
        try:
            nodes = snapshot()
        except (subprocess.TimeoutExpired, subprocess.CalledProcessError, ET.ParseError):
            continue
        if any("permissioncontroller" in node.get("package", "") for node in nodes):
            raise RuntimeError("O Android está pedindo uma permissão. Revise-a manualmente.")
        node = find(nodes)
        if node is not None:
            return node
        time.sleep(0.3)
    raise RuntimeError(detail)


def tap(node):
    bounds = [int(value) for value in re.findall(r"\d+", node.get("bounds", ""))]
    if len(bounds) != 4 or node.get("enabled") != "true":
        raise RuntimeError("Controle indisponível.")
    x1, y1, x2, y2 = bounds
    shell("input", "tap", str((x1 + x2) // 2), str((y1 + y2) // 2))


def paste(caption):
    forward = subprocess.Popen(
        ["ssh", "-NT", "-o", "BatchMode=yes", "-o", "ExitOnForwardFailure=yes", "-o", "ConnectTimeout=5",
         "-L", "127.0.0.1:18000:127.0.0.1:8000", SSH_HOST],
        stderr=subprocess.PIPE,
    )
    try:
        import socket
        for _ in range(30):
            if forward.poll() is not None:
                raise RuntimeError("Não foi possível abrir o canal privado da prancheta.")
            try:
                with socket.create_connection(("127.0.0.1", 18000), timeout=0.3):
                    break
            except OSError:
                time.sleep(0.15)
        else:
            raise RuntimeError("Canal da prancheta indisponível.")
        subprocess.run(["node", "-e", CLIPBOARD_CLIENT, caption], check=True, timeout=10)
        shell("input", "keyevent", "KEYCODE_PASTE")
    finally:
        forward.terminate()
        forward.communicate(timeout=5)


def screen_words(ocr):
    png = adb("exec-out", "screencap", "-p", text=False)
    return json.loads(subprocess.check_output([ocr], input=png, timeout=10))


def tap_ocr(ocr, label, region, required):
    for _ in range(7):
        words = screen_words(ocr)
        if all(any(term in word["text"].casefold() for word in words) for term in required):
            matches = [word for word in words if word["text"].casefold().strip(" .…") == label
                       and region[0] <= word["y"] <= region[1]]
            if len(matches) == 1:
                dimensions = shell("wm", "size")
                width, height = map(int, re.findall(r"(\d+)x(\d+)", dimensions)[-1])
                word = matches[0]
                shell("input", "tap", str(round(word["x"] * width)), str(round(word["y"] * height)))
                return
        time.sleep(0.4)
    raise RuntimeError(f"Controle {label} indisponível na etapa esperada.")


def finish_verified_gallery(ocr, caption):
    # Use only after confirming the selected photo and account on this device.
    tap_ocr(ocr, "next", (0.0, 0.15), ("new post", "recents"))
    tap_ocr(ocr, "next", (0.75, 0.94), ("filter",))
    tap_ocr(ocr, "add a caption", (0.35, 0.8), ("new post", "share"))
    wait_for(
        lambda view: next((item for item in view if item.get("resource-id") == APP + ":id/caption_input_text_view"
                          and item.get("focused") == "true"), None),
        "A legenda não recebeu foco.",
    )
    finish_caption(caption)


def finish_caption(caption):
    paste(caption)
    verify_caption(caption)


def verify_caption(caption):
    wait_for(lambda view: unique(view, resource="caption_input_text_view", text=caption), "A legenda na tela difere do texto esperado.")
    shell("input", "keyevent", "KEYCODE_BACK")
    wait_for(lambda view: unique(view, resource="caption_input_text_view", text=caption), "A legenda não foi preservada na revisão.")
    print("Aguardando aprovação: Android da Leninha, foto selecionada e legenda confirmada. Nenhum post publicado.")


def prepare_preview(filename, photo_label, caption):
    if not re.fullmatch(r"GHOST_[A-Z0-9_]+\.(jpg|png|webp)", filename) or not caption.strip() or len(caption) > 2200:
        raise ValueError("Foto ou legenda inválida.")
    photo_path = "/sdcard/DCIM/Camera/" + filename
    shell("test", "-s", photo_path)
    if not photo_label:
        saved_at = shell("date", "-r", photo_path, "+%B %e, %Y %l:%M %p").strip()
        photo_label = "Photo thumbnail created on " + " ".join(saved_at.split())
    activity = shell("dumpsys", "activity", "activities")
    if not any("mResumedActivity" in line and APP + "/" in line for line in activity.splitlines()):
        shell("am", "start", "-n", APP + "/com.instagram.mainactivity.InstagramMainActivity")
    try:
        nodes = snapshot()
    except (subprocess.TimeoutExpired, subprocess.CalledProcessError, ET.ParseError):
        nodes = snapshot()
    if unique(nodes, resource="action_bar_textview_title", text="New post") is not None:
        raise RuntimeError("Já existe uma prévia aberta. Preserve ou feche esse rascunho antes de iniciar outro.")
    if unique(nodes, resource="new_post_title", text="New post") is not None:
        raise RuntimeError("Já existe uma seleção de mídia aberta. A seleção foi preservada.")
    profile = unique(nodes, resource="action_bar_title", text=PROFILE)
    if profile is None:
        profile_tab = unique(nodes, resource="profile_tab", description="Profile")
        if profile_tab is None:
            raise RuntimeError("A conta não está em uma tela reconhecida do Instagram.")
        tap(profile_tab)
        wait_for(lambda view: unique(view, resource="action_bar_title", text=PROFILE), "Perfil da Leninha não confirmado.")
        nodes = snapshot()
    print("Perfil da Leninha verificado.")
    post = unique(nodes, text="Post") if unique(nodes, text="Story") is not None else None
    if post is None:
        create = unique(nodes, resource="profile_header_create_button", description="Create New")
        tap(create if create is not None else wait_for(
            lambda view: unique(view, resource="profile_header_create_button", description="Create New"),
            "Botão Criar indisponível.",
        ))
        post = wait_for(lambda view: unique(view, text="Post"), "Menu de publicação indisponível.")
    tap(post)

    def photo(view):
        candidates = [
            item for item in view
            if item.get("resource-id") == APP + ":id/gallery_grid_item_thumbnail"
            and item.get("content-desc", "").endswith(photo_label)
        ]
        return candidates[0] if len(candidates) == 1 else None

    tap(wait_for(photo, "A foto indicada não foi identificada de forma única na galeria."))
    print("Foto da DCIM selecionada.")
    wait_for(lambda view: unique(view, description="Photo preview thumbnail"), "A imagem não carregou na prévia da galeria.")
    crop = unique(snapshot(), resource="croptype_toggle_button", description="Change crop")
    if crop is not None:
        tap(crop)
    tap(wait_for(lambda view: unique(view, resource="next_button_textview", text="Next"), "Não foi possível avançar da galeria."))
    tap(wait_for(lambda view: unique(view, resource="media_thumbnail_tray_button", description="Next"), "Não foi possível avançar da edição."))
    field = wait_for(lambda view: unique(view, resource="caption_input_text_view"), "Campo de legenda indisponível.")
    if field.get("text") not in ("", "Add a caption…"):
        raise RuntimeError("A prévia já tem uma legenda. O texto existente foi preservado.")
    tap(field)
    wait_for(
        lambda view: next((item for item in view if item.get("resource-id") == APP + ":id/caption_input_text_view"
                          and item.get("focused") == "true"), None),
        "A legenda não recebeu foco.",
    )
    finish_caption(caption)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--photo", required=True)
    parser.add_argument("--photo-label", help="Sobrescreve a descrição da foto derivada da data do arquivo")
    parser.add_argument("--caption", required=True)
    parser.add_argument("--verified-gallery-ocr", help="Retoma uma galeria cuja foto selecionada foi conferida visualmente")
    parser.add_argument("--resume-test-caption", action="store_true",
                        help="Digita uma legenda ASCII de teste na prévia atual com campo vazio")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="ghostagent-") as session:
        SSH_SOCKET = session + "/ssh"
        subprocess.run(["ssh", "-M", "-S", SSH_SOCKET, "-fNT", "-o", "BatchMode=yes", "-o",
                        "ConnectTimeout=5", SSH_HOST], check=True, timeout=12)
        try:
            if args.resume_test_caption:
                if not re.fullmatch(r"GHOST_QA_[A-Z0-9_]+\.jpg", args.photo) or not re.fullmatch(r"[A-Za-z0-9 .]{1,100}", args.caption):
                    raise ValueError("Foto ou legenda de teste inválida.")
                shell("test", "-s", "/sdcard/DCIM/Camera/" + args.photo)
                nodes = snapshot()
                field = unique(nodes, resource="caption_input_text_view")
                if (field is None or field.get("focused") != "true"
                        or field.get("text") not in ("", "Add a caption…", "Add a caption...")
                        or unique(nodes, text="Share") is None):
                    raise RuntimeError("O campo da legenda da prévia precisa estar vazio e em foco.")
                shell("input", "text", args.caption.replace(" ", "%s"))
                verify_caption(args.caption)
            elif args.verified_gallery_ocr:
                if not re.fullmatch(r"GHOST_[A-Z0-9_]+\.(jpg|png|webp)", args.photo) or not 0 < len(args.caption.strip()) <= 2200:
                    raise ValueError("Foto ou legenda inválida.")
                shell("test", "-s", "/sdcard/DCIM/Camera/" + args.photo)
                finish_verified_gallery(args.verified_gallery_ocr, args.caption)
            else:
                prepare_preview(args.photo, args.photo_label, args.caption)
        finally:
            subprocess.run(["ssh", "-S", SSH_SOCKET, "-O", "exit", SSH_HOST],
                           capture_output=True, timeout=5, check=False)
