#!/usr/bin/env bash
# shellcheck disable=SC2034  # vars set here are consumed in install.sh after sourcing
# claude.sh — install scripts to $PREFIX, build the qmd index, merge hooks, register the MCP server.
# shellcheck shell=bash

install_scripts() {
  log "Installing runtime scripts → $PREFIX"
  run mkdir -p "$PREFIX/xdg-config/qmd" "$PREFIX/xdg-cache/qmd"

  # Model symlink so hf: refs resolve to an existing local cache (if present). Best-effort.
  local cache_models="${QMD_MODELS_DIR:-$HOME/.cache/qmd/models}"
  [ -d /root/.cache/qmd/models ] && [ ! -d "$cache_models" ] && cache_models=/root/.cache/qmd/models
  if [ -d "$cache_models" ]; then run ln -sfn "$cache_models" "$PREFIX/xdg-cache/qmd/models"; fi

  local fcpu=""
  [ "${GPU_ENABLED:-0}" = "1" ] || fcpu='export QMD_FORCE_CPU=1'

  # Pin Vulkan to the iGPU's ICD when set (keeps qmd off a discrete card reserved for inference).
  local vkicd=""
  [ -n "${VK_ICD_PIN:-}" ] && vkicd="export VK_ICD_FILENAMES=\"$VK_ICD_PIN\"; export VK_DRIVER_FILES=\"$VK_ICD_PIN\""

  local s
  for s in claude-recall.sh reindex.sh hook-userpromptsubmit.sh hook-posttooluse.sh hook-sessionstart.sh; do
    tmpl_fill "$REPO_DIR/scripts/$s" "$PREFIX/$s" \
      "PREFIX=$PREFIX" \
      "QMD_BIN=$QMD_BIN" \
      "QMD_EMBED_MODEL=$QMD_EMBED_MODEL" \
      "MEMORY_DIR=$MEMORY_DIR" \
      "FORCE_CPU_LINE=$fcpu" \
      "VK_ICD_LINE=$vkicd"
    run chmod 755 "$PREFIX/$s"
  done

  # GPU flag for GPU-aware deep mode
  if [ "${GPU_ENABLED:-0}" = "1" ]; then runsh ": > '$PREFIX/.gpu'"; else run rm -f "$PREFIX/.gpu"; fi
}

build_index() {
  log "Writing index.yml + building qmd index"
  build_openclaw_collections
  tmpl_fill "$REPO_DIR/templates/index.yml.tmpl" "$PREFIX/xdg-config/qmd/index.yml" \
    "MEMORY_DIR=$MEMORY_DIR" \
    "OPENCLAW_WS=$OPENCLAW_WS" \
    "OPENCLAW_COLLECTIONS=$OPENCLAW_COLLECTIONS" \
    "MODEL_EMBED=$MODEL_EMBED" \
    "MODEL_GENERATE=$MODEL_GENERATE" \
    "MODEL_RERANK=$MODEL_RERANK"
  # Ensure the memory dir + a MEMORY.md exist so qmd has something to index.
  run mkdir -p "$MEMORY_DIR"
  [ -f "$MEMORY_DIR/MEMORY.md" ] || runsh "printf '## Memory\n' > '$MEMORY_DIR/MEMORY.md'"
  runsh "XDG_CACHE_HOME='$PREFIX/xdg-cache' XDG_CONFIG_HOME='$PREFIX/xdg-config' QMD_EMBED_MODEL='$QMD_EMBED_MODEL' '$QMD_BIN' update"
  runsh "XDG_CACHE_HOME='$PREFIX/xdg-cache' XDG_CONFIG_HOME='$PREFIX/xdg-config' QMD_EMBED_MODEL='$QMD_EMBED_MODEL' '$QMD_BIN' embed"
}

merge_hooks() {
  log "Merging hooks → $SETTINGS_JSON"
  run mkdir -p "$(dirname "$SETTINGS_JSON")"
  local tmp_hooks="$PREFIX/.hooks.json"
  tmpl_fill "$REPO_DIR/templates/settings.hooks.json" "$tmp_hooks" "PREFIX=$PREFIX"
  run cp -p "$SETTINGS_JSON" "$SETTINGS_JSON.bak-qmdstack" 2>/dev/null || true
  run node "$REPO_DIR/lib/jsonedit.js" merge-hooks "$SETTINGS_JSON" "$tmp_hooks"
}

register_mcp() {
  log "Registering qmd MCP server → $CLAUDE_JSON"
  local envjson
  # Include the Vulkan iGPU pin in the MCP server env so the warm MCP process also stays on the iGPU.
  envjson="$(QMD_EMBED_MODEL="$QMD_EMBED_MODEL" PREFIX="$PREFIX" VK_ICD_PIN="${VK_ICD_PIN:-}" node -e \
    'const e={XDG_CACHE_HOME:process.env.PREFIX+"/xdg-cache",XDG_CONFIG_HOME:process.env.PREFIX+"/xdg-config",QMD_EMBED_MODEL:process.env.QMD_EMBED_MODEL}; if(process.env.VK_ICD_PIN){e.VK_ICD_FILENAMES=process.env.VK_ICD_PIN;e.VK_DRIVER_FILES=process.env.VK_ICD_PIN;} console.log(JSON.stringify(e))')"
  run node "$REPO_DIR/lib/jsonedit.js" add-mcp "$CLAUDE_JSON" "qmd" "$QMD_BIN" "$envjson" "200000"
}
