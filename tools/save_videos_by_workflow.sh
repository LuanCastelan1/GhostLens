#!/usr/bin/env bash
# Copia os vídeos de teste para uma pasta com o ID do workflow no nome.
# Uso: bash tools/save_videos_by_workflow.sh
# ou:  bash tools/save_videos_by_workflow.sh /caminho/da/Downloads /caminho/de/saida
set -u
SRC="${1:-$HOME/Downloads}"
OUT="${2:-$SRC/VIDEOS_TESTE_POR_WORKFLOW}"
mkdir -p "$OUT" || { echo "Sem permissão para criar $OUT"; exit 1; }

copy_one() {
  local rel="$1" id="$2" label="$3"
  local src="$SRC/$rel"
  [ -f "$src" ] || { echo "skip (não existe): $rel"; return; }
  local dst="$OUT/WF_${id}_${label}.mp4"
  if ffmpeg -v error -y -i "$src" -c copy -movflags +use_metadata_tags \
      -metadata "comment=workflow_id=$id; model=$label" "$dst" 2>/dev/null; then
    echo "ok: $dst"
  else
    cp "$src" "$dst" && echo "copiado sem metadata: $dst"
  fi
}

copy_one "video_fast_test.mp4" "2127987099545980930" "VIDEO_FAST_5s"
copy_one "teste_video_hd_5s.mp4" "2127987163262816257" "VIDEO_HD_5s"
copy_one "teste_video_hd_10s.mp4" "2127987163262816257" "VIDEO_HD_10s"
copy_one "teste_video_hd_15s.mp4" "2127987163262816257" "VIDEO_HD_15s"
copy_one "teste_video_prime_5s.mp4" "2127993708397547522" "VIDEO_PRIME_5s"
copy_one "teste_video_prime_10s.mp4" "2127993708397547522" "VIDEO_PRIME_10s"
copy_one "teste_video_prime_15s.mp4" "2127993708397547522" "VIDEO_PRIME_15s"
copy_one "teste_video_transicao_5s.mp4" "2127904763961757697" "TRANSICAO_UGC_5s"
copy_one "teste_video_transicao_10s.mp4" "2127904763961757697" "TRANSICAO_UGC_10s"
copy_one "teste_video_transicao_15s.mp4" "2127904763961757697" "TRANSICAO_UGC_15s"
copy_one "teste_video_alta_fidelidade_5s.mp4" "2128003498499837954" "ALTA_FIDELIDADE_5s"
copy_one "VIDEOS_TESTE_GHOSTLENS/05_H3_FLASH_864/video_flash_5s.mp4" "2128307194450354178" "VIDEO_FLASH_5s"
copy_one "VIDEOS_TESTE_GHOSTLENS/05_H3_FLASH_864/transicao_flash_5s.mp4" "2128189152234659842" "TRANSICAO_FLASH_06MP_5s"
copy_one "rh_pika_first_test.mp4" "2127993708397547522" "VIDEO_PRIME_045MP_5s"
copy_one "rh_pika_first_1mp_test.mp4" "2127993708397547522" "VIDEO_PRIME_1MP_5s"
copy_one "rh_pika_first_1mp_test_10s.mp4" "2127993708397547522" "VIDEO_PRIME_1MP_10s"
copy_one "rh_pika_first_1mp_test_15s.mp4" "2127993708397547522" "VIDEO_PRIME_1MP_15s"
copy_one "rh_pika_dual_test.mp4" "2127904763961757697" "TRANSICAO_UGC_045MP_5s"
copy_one "rh_pika_dual_1mp_test.mp4" "2127904763961757697" "TRANSICAO_UGC_1MP_5s"
copy_one "rh_pika_dual_1mp_test_10s.mp4" "2127904763961757697" "TRANSICAO_UGC_1MP_10s"
copy_one "rh_pika_dual_1mp_test_15s.mp4" "2127904763961757697" "TRANSICAO_UGC_1MP_15s"
copy_one "rh_h3first_test_5s.mp4" "2128307194450354178" "VIDEO_FLASH_RAW_5s"
copy_one "rh_h3fl_test_5s.mp4" "2128189152234659842" "TRANSICAO_FLASH_RAW_06MP_5s"
copy_one "rh_newgen_test_5s.mp4" "2128003498499837954" "ALTA_FIDELIDADE_RAW_5s"

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
if [ -f "$PROJECT_DIR/test_outputs/h3_transition_1mp_5s.mp4" ]; then
  cp "$PROJECT_DIR/test_outputs/h3_transition_1mp_5s.mp4" "$OUT/WF_2128189152234659842_TRANSICAO_FLASH_1MP_5s.mp4"     && echo "ok: $OUT/WF_2128189152234659842_TRANSICAO_FLASH_1MP_5s.mp4"
fi
echo "Pronto. Arquivos em: $OUT"
