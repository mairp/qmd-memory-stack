#!/usr/bin/env bash
# uninstall.sh — revert what install.sh did. Does NOT delete your memory dir (your notes are safe).
set -euo pipefail
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$REPO_DIR/lib/common.sh"

PREFIX="${PREFIX:-$HOME/.claude/qmd}"
CLAUDE_HOME="${CLAUDE_HOME:-$HOME/.claude}"
SETTINGS_JSON="${SETTINGS_JSON:-$CLAUDE_HOME/settings.json}"
CLAUDE_JSON="${CLAUDE_JSON:-$HOME/.claude.json}"

while [ $# -gt 0 ]; do
  case "$1" in
    --prefix) PREFIX="$2"; shift 2 ;;
    --settings) SETTINGS_JSON="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) echo "Usage: ./uninstall.sh [--prefix DIR] [--settings FILE] [--dry-run]"; exit 0 ;;
    *) die "unknown option: $1" ;;
  esac
done

log "Removing hooks whose command lives under $PREFIX"
run node "$REPO_DIR/lib/jsonedit.js" unmerge-hooks "$SETTINGS_JSON" "$PREFIX"
log "Removing qmd MCP server entry"
run node "$REPO_DIR/lib/jsonedit.js" remove-mcp "$CLAUDE_JSON" "qmd"
log "Removing install dir (index + scripts) — your memory notes are NOT touched"
run rm -rf "$PREFIX"
ok "Uninstalled. (settings.json/claude.json backups *.bak-qmdstack kept if any.)"
