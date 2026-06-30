#!/usr/bin/env bash
# reindex.sh — refresh the qmd index. Safe to run in background / concurrently (flock-guarded).
# Installer rewrites the @@VARS@@.
set -u
export XDG_CACHE_HOME="@@PREFIX@@/xdg-cache"
export XDG_CONFIG_HOME="@@PREFIX@@/xdg-config"
export QMD_EMBED_MODEL="@@QMD_EMBED_MODEL@@"
@@FORCE_CPU_LINE@@
@@VK_ICD_LINE@@
QMD="@@QMD_BIN@@"
LOCK="@@PREFIX@@/.reindex.lock"
# flock -n: if a reindex is already running, skip silently (no pile-ups).
exec 9>"$LOCK" || exit 0
flock -n 9 || exit 0
"$QMD" update >/dev/null 2>&1 || exit 0
"$QMD" embed  >/dev/null 2>&1 || exit 0   # incremental: only new/changed docs
exit 0
