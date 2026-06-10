#!/usr/bin/env bash
# shellcheck disable=SC2034  # vars set here are consumed in install.sh after sourcing
# detect.sh — environment detection. Sets globals consumed by install.sh.
# shellcheck shell=bash

detect_os() {
  OS_ID="unknown"; PKG_MGR=""
  if [ -r /etc/os-release ]; then . /etc/os-release; OS_ID="${ID:-unknown}"; fi
  if command -v apt-get >/dev/null 2>&1; then PKG_MGR=apt
  elif command -v dnf    >/dev/null 2>&1; then PKG_MGR=dnf
  elif command -v pacman >/dev/null 2>&1; then PKG_MGR=pacman
  elif command -v zypper >/dev/null 2>&1; then PKG_MGR=zypper
  fi
}

detect_core_tools() {
  command -v node >/dev/null 2>&1 || die "node not found (required; qmd is a Node app)"
  NODE_BIN="$(command -v node)"
  QMD_BIN="${QMD_BIN:-$(command -v qmd || true)}"
  [ -n "$QMD_BIN" ] && [ -x "$QMD_BIN" ] || die "qmd binary not found. Install qmd, or set QMD_BIN=/path/to/qmd"
}

# Claude Code auto-memory dir: ~/.claude/projects/<encoded-cwd>/memory, where Claude encodes the
# absolute project path by replacing every '/' with '-'. Allow override via --memory-dir / $MEMORY_DIR.
detect_memory_dir() {
  if [ -n "${MEMORY_DIR:-}" ]; then return; fi
  local base="${CLAUDE_HOME:-$HOME/.claude}/projects"
  local proj="${MEMORY_PROJECT_DIR:-$PWD}"
  local enc; enc="$(printf '%s' "$proj" | sed 's#/#-#g')"
  MEMORY_DIR="$base/$enc/memory"
}

detect_openclaw() {
  OPENCLAW_WS="${OPENCLAW_WS:-}"
  if [ -z "$OPENCLAW_WS" ]; then
    for c in "$HOME/.openclaw/workspace" /root/.openclaw/workspace; do
      [ -d "$c" ] && { OPENCLAW_WS="$c"; break; }
    done
  fi
  [ -n "$OPENCLAW_WS" ] && [ -d "$OPENCLAW_WS" ] && OPENCLAW_PRESENT=1 || OPENCLAW_PRESENT=0
}

# GPU vendor: nvidia | intel | amd | none
detect_gpu() {
  GPU_VENDOR="none"
  if command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi -L >/dev/null 2>&1; then
    GPU_VENDOR="nvidia"
  elif [ -e /dev/dri/renderD128 ]; then
    if command -v lspci >/dev/null 2>&1; then
      local vga; vga="$(lspci 2>/dev/null | grep -iE 'vga|3d|display')"
      if   printf '%s' "$vga" | grep -qi intel; then GPU_VENDOR="intel"
      elif printf '%s' "$vga" | grep -qiE 'amd|ati|radeon'; then GPU_VENDOR="amd"
      else GPU_VENDOR="intel"; fi   # render node present, assume integrated
    else
      GPU_VENDOR="intel"
    fi
  fi
}
