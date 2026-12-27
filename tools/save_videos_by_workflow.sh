#!/usr/bin/env bash
# Migra os vídeos de teste antigos para pastas por workflow.
# Uso: bash tools/save_videos_by_workflow.sh [origem] [destino]
# Padrão: origem ~/Downloads, destino <projeto>/test_outputs/WORKFLOW_TESTS
set -u
SRC="${1:-$HOME/Downloads}"
ROOT="${2:-$(cd "$(dirname "$0")/.." && pwd)/test_outputs/WORKFLOW_TESTS}"
SAVE="$(cd "$(dirname "$0")" && pwd)/save_generation_to_workflow.sh"
mkdir -p "$ROOT" || { echo "Sem permissão para criar $ROOT"; exit 1; }
save() {
  local id="$1" rel="$2" label="$3" name="$4"
  local f="$SRC/$rel"
  if [ ! -f "$f" ] && [ -f "$SRC/VIDEOS_TESTE_GHOSTLENS/$rel" ]; then f="$SRC/VIDEOS_TESTE_GHOSTLENS/$rel"; fi
  if [ -f "$f" ]; then
    WORKFLOW_TESTS_ROOT="$ROOT" bash "$SAVE" "$id" "$f" "$label" "$name" >/dev/null && echo "ok: $name / $label"
  else
    echo "skip: $rel"
  fi
}
save 2127987099545980930 "video_fast_test.mp4" "VIDEO_FAST_5s" "Vídeo Fast"
save 2127987163262816257 "teste_video_hd_5s.mp4" "VIDEO_HD_5s" "Vídeo HD"
save 2127987163262816257 "teste_video_hd_10s.mp4" "VIDEO_HD_10s" "Vídeo HD"
save 2127987163262816257 "teste_video_hd_15s.mp4" "VIDEO_HD_15s" "Vídeo HD"
save 2127993708397547522 "teste_video_prime_5s.mp4" "VIDEO_PRIME_5s" "Vídeo Prime"
save 2127993708397547522 "teste_video_prime_10s.mp4" "VIDEO_PRIME_10s" "Vídeo Prime"
save 2127993708397547522 "teste_video_prime_15s.mp4" "VIDEO_PRIME_15s" "Vídeo Prime"
save 2127904763961757697 "teste_video_transicao_5s.mp4" "TRANSICAO_UGC_5s" "Transição UGC"
save 2127904763961757697 "teste_video_transicao_10s.mp4" "TRANSICAO_UGC_10s" "Transição UGC"
save 2127904763961757697 "teste_video_transicao_15s.mp4" "TRANSICAO_UGC_15s" "Transição UGC"
save 2128003498499837954 "teste_video_alta_fidelidade_5s.mp4" "ALTA_FIDELIDADE_5s" "Alta Fidelidade"
save 2128307194450354178 "VIDEOS_TESTE_GHOSTLENS/05_H3_FLASH_864/video_flash_5s.mp4" "VIDEO_FLASH_5s" "Vídeo Flash"
save 2128189152234659842 "VIDEOS_TESTE_GHOSTLENS/05_H3_FLASH_864/transicao_flash_5s.mp4" "TRANSICAO_FLASH_06MP_5s" "Transição Flash"
save 2127993708397547522 "rh_pika_first_test.mp4" "VIDEO_PRIME_045MP_5s" "Vídeo Prime"
save 2127993708397547522 "rh_pika_first_1mp_test.mp4" "VIDEO_PRIME_1MP_5s" "Vídeo Prime"
save 2127993708397547522 "rh_pika_first_1mp_test_10s.mp4" "VIDEO_PRIME_1MP_10s" "Vídeo Prime"
save 2127993708397547522 "rh_pika_first_1mp_test_15s.mp4" "VIDEO_PRIME_1MP_15s" "Vídeo Prime"
save 2127904763961757697 "rh_pika_dual_test.mp4" "TRANSICAO_UGC_045MP_5s" "Transição UGC"
save 2127904763961757697 "rh_pika_dual_1mp_test.mp4" "TRANSICAO_UGC_1MP_5s" "Transição UGC"
save 2127904763961757697 "rh_pika_dual_1mp_test_10s.mp4" "TRANSICAO_UGC_1MP_10s" "Transição UGC"
save 2127904763961757697 "rh_pika_dual_1mp_test_15s.mp4" "TRANSICAO_UGC_1MP_15s" "Transição UGC"
save 2128307194450354178 "rh_h3first_test_5s.mp4" "VIDEO_FLASH_RAW_5s" "Vídeo Flash"
save 2128189152234659842 "rh_h3fl_test_5s.mp4" "TRANSICAO_FLASH_RAW_06MP_5s" "Transição Flash"
save 2128003498499837954 "rh_newgen_test_5s.mp4" "ALTA_FIDELIDADE_RAW_5s" "Alta Fidelidade"
echo "Pronto. Estrutura em: $ROOT"
