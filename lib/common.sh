#!/usr/bin/env bash
# shellcheck disable=SC2034  # vars set here are consumed in install.sh after sourcing
# common.sh — shared helpers. Sourced by install.sh / uninstall.sh.
# shellcheck shell=bash

# --- logging ---
_c() { [ -t 1 ] && printf '\033[%sm' "$1" || true; }
log()  { printf '%s%s%s\n' "$(_c '0;36')" "›  $*" "$(_c 0)"; }
ok()   { printf '%s%s%s\n' "$(_c '0;32')" "✓  $*" "$(_c 0)"; }
warn() { printf '%s%s%s\n' "$(_c '0;33')" "⚠  $*" "$(_c 0)" >&2; }
err()  { printf '%s%s%s\n' "$(_c '0;31')" "✗  $*" "$(_c 0)" >&2; }
die()  { err "$@"; exit 1; }

# --- dry-run aware execution ---
DRY_RUN="${DRY_RUN:-0}"
run() {
  if [ "$DRY_RUN" = "1" ]; then printf '   [dry-run] %s\n' "$*"; return 0; fi
  "$@"
}
# run a shell snippet (for redirections/pipes) under dry-run awareness
runsh() {
  if [ "$DRY_RUN" = "1" ]; then printf '   [dry-run] sh: %s\n' "$1"; return 0; fi
  bash -c "$1"
}

# Fill @@PLACEHOLDER@@ tokens in a file using a list of KEY=VALUE pairs.
# Usage: tmpl_fill <src> <dst> KEY=VAL [KEY=VAL ...]
tmpl_fill() {
  local src="$1" dst="$2"; shift 2
  local content; content="$(cat "$src")"
  local pair k v
  for pair in "$@"; do
    k="${pair%%=*}"; v="${pair#*=}"
    # use awk for safe literal replacement (no regex/sed-delimiter issues)
    content="$(K="@@${k}@@" V="$v" awk 'BEGIN{k=ENVIRON["K"];v=ENVIRON["V"]}
      {n=index($0,k); while(n>0){ $0=substr($0,1,n-1) v substr($0,n+length(k)); n=index($0,k) } print}' <<<"$content")"
  done
  if [ "$DRY_RUN" = "1" ]; then printf '   [dry-run] write %s\n' "$dst"; else printf '%s\n' "$content" > "$dst"; fi
}

# pkg manager install (best-effort, fail-open by caller's choice)
pkg_install() {
  case "$PKG_MGR" in
    apt) run env DEBIAN_FRONTEND=noninteractive apt-get install -y "$@" ;;
    dnf) run dnf install -y "$@" ;;
    pacman) run pacman -S --noconfirm "$@" ;;
    zypper) run zypper install -y "$@" ;;
    *) warn "no known package manager; install manually: $*"; return 1 ;;
  esac
}

confirm_var() { printf '   %-16s = %s\n' "$1" "$2"; }
