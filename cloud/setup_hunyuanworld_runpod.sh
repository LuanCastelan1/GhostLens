#!/usr/bin/env bash
# ============================================================================
# GhostLens • Setup & Teste Rápido do HunyuanWorld-1.0-lite no RunPod (24GB VRAM)
#
# Pod recomendado: RTX 3090 / RTX A5000 / RTX 4090 (24 GB VRAM)
# Template: RunPod PyTorch 2.4 (CUDA 12.x) | Disco: 60 GB
#
# Uso no terminal do Pod:
#   bash setup_hunyuanworld_runpod.sh
# ============================================================================
set -euo pipefail

WORKDIR="/workspace/HunyuanWorld-1.0"
OUTDIR="/workspace/ghost_3d_out"
mkdir -p "$OUTDIR"

echo "=== 1. Dependências do sistema ==="
apt-get update -y && apt-get install -y git git-lfs ffmpeg libgl1 libglib2.0-0
git lfs install

echo "=== 2. Clonando Tencent-Hunyuan/HunyuanWorld-1.0 ==="
if [ ! -d "$WORKDIR" ]; then
  git clone https://github.com/Tencent-Hunyuan/HunyuanWorld-1.0.git "$WORKDIR"
fi
cd "$WORKDIR"

pip install --upgrade pip
pip install -r requirements.txt
pip install huggingface_hub

echo "=== 3. Testando com sua imagem ou panorama 360 ==="
cat << 'EOF'

Pronto! Para gerar um cenário 3D navegável (.glb / .ply):

1) Envie sua imagem (ou panorama 360° gerado no GhostLens) para /workspace/input.jpg
   Exemplo:
   wget -O /workspace/input.jpg "SUA_URL_DA_IMAGEM"

2) Rode a geração (modo Lite / FP8 para caber em 24 GB VRAM):
   cd /workspace/HunyuanWorld-1.0
   python3 demo_panogen.py --image_path /workspace/input.jpg --output_path /workspace/ghost_3d_out --fp8_attention --fp8_gemm

3) Para baixar os arquivos .glb / .ply gerados:
   cd /workspace/ghost_3d_out && python3 -m http.server 8888
   (ou baixe direto pelo Jupyter/File Browser do RunPod em /workspace/ghost_3d_out)

4) Abra o .glb / .ply no GhostCam 3D: https://www.ghostlens.cloud/ghostcam3d.html
   ⚠️ Lembre de dar STOP/TERMINATE no Pod quando terminar os testes!
EOF
