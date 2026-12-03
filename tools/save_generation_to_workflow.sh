#!/usr/bin/env bash
# Salva uma geração na pasta do workflow, com metadata e log.
# Uso: bash tools/save_generation_to_workflow.sh <workflow_id> <arquivo> [label] [nome_workflow] [observacoes]
set -u
ROOT="${WORKFLOW_TESTS_ROOT:-$(cd "$(dirname "$0")/.." && pwd)/test_outputs/WORKFLOW_TESTS}"
ID="${1:-}"; SRC="${2:-}"; LABEL="${3:-}"; NAME="${4:-}"; NOTES="${5:-}"
if [ -z "$ID" ] || [ -z "$SRC" ]; then
  echo "Uso: bash tools/save_generation_to_workflow.sh <workflow_id> <arquivo> [label] [nome_workflow] [observacoes]" >&2
  exit 1
fi
[ -f "$SRC" ] || { echo "Arquivo não encontrado: $SRC" >&2; exit 1; }
mkdir -p "$ROOT" || { echo "Sem permissão para criar $ROOT" >&2; exit 1; }
DIR="$(find "$ROOT" -maxdepth 1 -type d -name "${ID}_*" 2>/dev/null | head -n 1)"
if [ -z "$DIR" ]; then
  DIR="$ROOT/${ID}_WORKFLOW_${ID}"
fi
mkdir -p "$DIR/generations"
if [ ! -f "$DIR/INFO.md" ]; then
  cat > "$DIR/INFO.md" <<EOF
# ${NAME:-Workflow $ID}

- Workflow ID: \`$ID\`
- Tipo: (a definir)
- Status: testando
- Melhor geração: (a definir)
- Nome comercial: (a definir)
- Preço: (a definir)
- Observações:

## Gerações
EOF
fi
BASE="${LABEL:-$(basename "$SRC")}"
BASE="$(printf '%s' "$BASE" | sed 's/\.[^.]*$//' | tr -cs 'A-Za-z0-9._-' '_' | sed 's/^_//;s/_$//')"
EXT="${SRC##*.}"
[ "$EXT" = "$SRC" ] && EXT="mp4"
DEST="$DIR/generations/${BASE}.${EXT}"
if [ -f "$DEST" ]; then DEST="$DIR/generations/${BASE}_$(date '+%Y%m%d_%H%M%S').${EXT}"; fi
COPIED=0
if command -v ffmpeg >/dev/null 2>&1 && { [ "$EXT" = "mp4" ] || [ "$EXT" = "mov" ] || [ "$EXT" = "webm" ]; }; then
  if ffmpeg -v error -y -i "$SRC" -c copy -movflags +use_metadata_tags \
      -metadata "comment=workflow_id=$ID; label=$BASE" "$DEST" 2>/dev/null; then
    COPIED=1
  fi
fi
if [ "$COPIED" -eq 0 ]; then cp "$SRC" "$DEST" || { echo "Falha ao copiar" >&2; exit 1; }; fi
DUR=""; W=""; H=""
if command -v ffprobe >/dev/null 2>&1; then
  read -r W H < <(ffprobe -v error -select_streams v:0 -show_entries stream=width,height -of csv=p=0 "$DEST" 2>/dev/null | awk -F, '{print $1" "$2}')
  DUR="$(ffprobe -v error -show_entries format=duration -of default=nw=1:nk=1 "$DEST" 2>/dev/null | awk '{printf "%.2f",$1}')"
fi
LOG="$ROOT/generations.csv"
if [ ! -f "$LOG" ]; then
  echo 'data,workflow_id,arquivo,duracao_s,largura,altura,custo_usd,tempo_s,prompt,observacoes' > "$LOG"
fi
REL="${DEST#$ROOT/}"
printf '%s,%s,%s,%s,%s,%s,,,%s\n' "$(date '+%Y-%m-%d %H:%M')" "$ID" "$REL" "${DUR:-}" "${W:-}" "${H:-}" "$(printf '%s' "$NOTES" | tr ',' ';')" >> "$LOG"
echo "$DEST"
