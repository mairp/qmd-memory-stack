#!/usr/bin/env bash
# install.sh — deploy the qmd RAG memory stack for Claude Code (+ optional OpenClaw share, GPU offload).
# Idempotent. Fail-open on GPU. See README.md / docs/TUTORIAL.md.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/common.sh
. "$REPO_DIR/lib/common.sh"
. "$REPO_DIR/lib/detect.sh"
. "$REPO_DIR/lib/gpu.sh"
. "$REPO_DIR/lib/openclaw.sh"
. "$REPO_DIR/lib/claude.sh"

# --- defaults (override via env or flags) ---
PREFIX="${PREFIX:-$HOME/.claude/qmd}"
CLAUDE_HOME="${CLAUDE_HOME:-$HOME/.claude}"
SETTINGS_JSON="${SETTINGS_JSON:-$CLAUDE_HOME/settings.json}"
CLAUDE_JSON="${CLAUDE_JSON:-$HOME/.claude.json}"
WANT_GPU=1
FORCE_IGPU=0
WITH_OPENCLAW=0
MEM_EXPLICIT="${MEM_EXPLICIT:-0}"
MODEL_EMBED="${MODEL_EMBED:-hf:Qwen/Qwen3-Embedding-0.6B-GGUF/Qwen3-Embedding-0.6B-Q8_0.gguf}"
MODEL_GENERATE="${MODEL_GENERATE:-hf:tobil/qmd-query-expansion-1.7B-gguf/qmd-query-expansion-1.7B-q4_k_m.gguf}"
MODEL_RERANK="${MODEL_RERANK:-hf:ggml-org/Qwen3-Reranker-0.6B-Q8_0-GGUF/qwen3-reranker-0.6b-q8_0.gguf}"
QMD_EMBED_MODEL="${QMD_EMBED_MODEL:-$MODEL_EMBED}"

usage() {
  cat <<EOF
Usage: ./install.sh [options]
  --prefix DIR        install dir for scripts+index    (default: \$HOME/.claude/qmd)
  --memory-dir DIR    Claude auto-memory dir to index   (default: derived from \$PWD)
  --settings FILE     Claude settings.json              (default: \$HOME/.claude/settings.json)
  --no-gpu            force CPU mode (skip GPU enablement)
  --igpu              force the integrated GPU (Vulkan) even if a discrete NVIDIA card is present, and
                      pin qmd's Vulkan loader to the iGPU ICD (reserves the dGPU for, e.g., inference)
  --with-openclaw     also add Claude memory read-only into OpenClaw's index (symmetric share)
  --dry-run           print actions, change nothing
  -h, --help
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --prefix) PREFIX="$2"; shift 2 ;;
    --memory-dir) MEMORY_DIR="$2"; MEM_EXPLICIT=1; shift 2 ;;
    --settings) SETTINGS_JSON="$2"; shift 2 ;;
    --no-gpu) WANT_GPU=0; shift ;;
    --igpu) FORCE_IGPU=1; shift ;;
    --with-openclaw) WITH_OPENCLAW=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
done

log "Detecting environment…"
detect_os
detect_core_tools
detect_memory_dir
detect_openclaw
detect_gpu

echo
log "Resolved configuration:"
confirm_var OS "$OS_ID ($PKG_MGR)"
confirm_var qmd "$QMD_BIN"
confirm_var node "$NODE_BIN"
confirm_var PREFIX "$PREFIX"
confirm_var MEMORY_DIR "$MEMORY_DIR"
confirm_var settings.json "$SETTINGS_JSON"
confirm_var claude.json "$CLAUDE_JSON"
confirm_var GPU "$GPU_VENDOR (want=$WANT_GPU)"
confirm_var OpenClaw "$([ "$OPENCLAW_PRESENT" = 1 ] && echo "$OPENCLAW_WS" || echo 'not found')"
confirm_var embed_model "$QMD_EMBED_MODEL"
echo

# Footgun guard: the memory dir is derived from $PWD (Claude encodes the project path). If it was
# derived (not passed) AND doesn't already exist, we're likely pointed at the wrong place — warn loudly.
if [ "$MEM_EXPLICIT" != "1" ] && [ ! -d "$MEMORY_DIR" ]; then
  warn "MEMORY_DIR was derived from the current directory ($PWD) and does not exist yet:"
  warn "    $MEMORY_DIR"
  warn "If that's not your Claude project's memory dir, re-run from your project root or pass"
  warn "    --memory-dir <~/.claude/projects/<encoded-cwd>/memory>"
  if [ "$DRY_RUN" != "1" ] && [ -t 0 ]; then
    printf '   Continue with this path? [y/N] '; read -r _ans
    case "$_ans" in y|Y|yes) ;; *) die "aborted — re-run with --memory-dir"; esac
  fi
fi

enable_gpu
install_scripts
build_index
merge_hooks
register_mcp
[ "$WITH_OPENCLAW" = "1" ] && wire_openclaw_reverse

echo
ok "Install complete."
log "Verify:  '$PREFIX/claude-recall.sh' -m fast \"<a topic in your memory>\""
log "GPU mode: $([ -f "$PREFIX/.gpu" ] && echo 'GPU (offload enabled)' || echo 'CPU')"
log "Start a NEW Claude Code session to load the hooks + MCP server."
