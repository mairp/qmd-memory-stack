#!/usr/bin/env bash
# shellcheck disable=SC2034  # vars set here are consumed in install.sh after sourcing
# openclaw.sh — OpenClaw shared-memory wiring. Sets OPENCLAW_COLLECTIONS (YAML snippet for the
# Claude index) and optionally adds the reverse read-only collection into OpenClaw's index.
# shellcheck shell=bash

# Build the read-only openclaw-* collections snippet for the Claude index.yml (one-way share).
build_openclaw_collections() {
  OPENCLAW_COLLECTIONS=""
  [ "${OPENCLAW_PRESENT:-0}" = "1" ] || return 0
  local memdir="$OPENCLAW_WS/memory"
  OPENCLAW_COLLECTIONS=$(cat <<YAML
  openclaw-memory-root:
    path: $OPENCLAW_WS
    pattern: MEMORY.md
  openclaw-memory-dir:
    path: $memdir
    pattern: "**/*.md"
YAML
)
  log "OpenClaw detected at $OPENCLAW_WS → adding read-only shared collections"
}

# Optional (--with-openclaw): add Claude's memory dir as a read-only collection to OpenClaw's own
# index.yml so OpenClaw can recall what Claude learns (symmetric). Best-effort; backs up first.
wire_openclaw_reverse() {
  [ "${OPENCLAW_PRESENT:-0}" = "1" ] || { warn "--with-openclaw: OpenClaw not found, skipping"; return 0; }
  local oc_index
  oc_index="$(find "$HOME/.openclaw" /root/.openclaw -path '*/qmd/xdg-config/qmd/index.yml' 2>/dev/null | head -1)"
  [ -n "$oc_index" ] || { warn "--with-openclaw: OpenClaw index.yml not found, skipping reverse wiring"; return 0; }
  if grep -q 'claude-shared-memory' "$oc_index" 2>/dev/null; then
    ok "OpenClaw already has claude-shared-memory collection"; return 0
  fi
  log "Adding claude-shared-memory (read-only) to OpenClaw index: $oc_index"
  run cp -p "$oc_index" "$oc_index.bak-qmdstack"
  runsh "cat >> '$oc_index' <<YAML

  # added by qmd-memory-stack (read-only share of Claude Code's memory)
  claude-shared-memory:
    path: $MEMORY_DIR
    pattern: \"**/*.md\"
YAML"
  warn "Run OpenClaw's qmd 'update && embed' to index the new collection (left to you / OpenClaw's cron)."
}
