#!/usr/bin/env bash
# SessionStart hook: refresh a cached GPU flag, then kick off a background index refresh.
# Never blocks session start.
set -u
export XDG_CACHE_HOME="@@PREFIX@@/xdg-cache"
export XDG_CONFIG_HOME="@@PREFIX@@/xdg-config"
@@VK_ICD_LINE@@
QMD="@@QMD_BIN@@"
GPU_FLAG="@@PREFIX@@/.gpu"
# Cache whether qmd sees a GPU (drives GPU-aware deep mode in claude-recall.sh). Best-effort.
if "$QMD" doctor 2>/dev/null | grep -qiE 'GPU (vulkan|cuda|metal)'; then
  : > "$GPU_FLAG"
else
  rm -f "$GPU_FLAG"
fi
"@@PREFIX@@/reindex.sh" >/dev/null 2>&1 & disown
exit 0
