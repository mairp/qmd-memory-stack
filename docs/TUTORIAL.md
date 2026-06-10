# Tutorial

A guided path: understand → install → verify → troubleshoot.

## 0. Prerequisites

- **Node.js** (v18+) and the **qmd** binary on `PATH`: `npm i -g @tobilu/qmd` (or set `QMD_BIN`).
- **Claude Code** installed (this configures *its* memory).
- First run downloads the GGUF models (~2.4 GB) into qmd's cache. With an existing OpenClaw install the
  models are already present and get symlinked (no re-download).
- Optional: **OpenClaw** — auto-detected to add a read-only shared-memory view.

## 1. Understand what gets installed

| Path | What |
|------|------|
| `$PREFIX/xdg-config/qmd/index.yml` | qmd collections + model refs (`$PREFIX` defaults to `~/.claude/qmd`) |
| `$PREFIX/xdg-cache/qmd/index.sqlite` | the search index (FTS5 + vectors) |
| `$PREFIX/claude-recall.sh` | the recall wrapper (fast/deep/query) |
| `$PREFIX/reindex.sh`, `hook-*.sh` | freshness + the three hook entrypoints |
| `~/.claude/settings.json` | gains `UserPromptSubmit` / `SessionStart` / `PostToolUse` hooks (merged) |
| `~/.claude.json` | gains the `qmd` MCP server entry |

Nothing else is touched. A backup `*.bak-qmdstack` is written before editing the JSON files.

## 2. Install

```bash
./install.sh --dry-run          # read the plan first — changes nothing
./install.sh                    # do it
```

The installer prints the **resolved configuration** (OS, qmd, GPU vendor, memory dir, OpenClaw) before
acting — eyeball it. If the derived `MEMORY_DIR` is wrong (it's based on the current directory), pass
`--memory-dir /correct/path`. The Claude memory dir is `~/.claude/projects/<encoded-cwd>/memory`, where
the project path has every `/` replaced by `-` (so `/home/me` → `-home-me`).

Then **start a new Claude Code session** so it loads the hooks and MCP server.

## 3. Verify

```bash
# Fast path (BM25, no model) — should return a <memory-recall> block in well under a second:
"$PREFIX/claude-recall.sh" -m fast "<a topic you have a note about>"

# Deep path (semantic vector recall):
"$PREFIX/claude-recall.sh" -m deep "<a fuzzier phrasing of that topic>"

# Index health + GPU status:
XDG_CACHE_HOME="$PREFIX/xdg-cache" XDG_CONFIG_HOME="$PREFIX/xdg-config" qmd status
XDG_CACHE_HOME="$PREFIX/xdg-cache" XDG_CONFIG_HOME="$PREFIX/xdg-config" qmd doctor   # look for "GPU vulkan"
```

In a live Claude Code session, your next prompt should arrive with a `<memory-recall>` block when it's
relevant to a stored note — that confirms the `UserPromptSubmit` hook is wired. Writing a file under the
memory dir should trigger a background reindex (the `PostToolUse` hook).

## 4. Day-to-day usage

- **Write memory** as normal Markdown under `$MEMORY_DIR`: keep `MEMORY.md` a lean L1 index, put detail
  in `infra/`, `projects/`, etc. The `PostToolUse` hook reindexes automatically.
- **Recall** happens three ways: auto-injected fast BM25 on every prompt; on-demand `claude-recall.sh
  -m deep "…"`; or the native MCP `qmd` tools for hybrid search.
- **GPU**: if a supported GPU is present and verified, `deep` automatically upgrades to full-hybrid
  quality (a `.gpu` flag under `$PREFIX`, refreshed each session).

## 5. Troubleshoot

| Symptom | Fix |
|---------|-----|
| `qmd binary not found` | `npm i -g @tobilu/qmd`, or `QMD_BIN=/path ./install.sh` |
| Wrong `MEMORY_DIR` detected | `./install.sh --memory-dir /correct/path` |
| Recall returns nothing for a real question | expected for `fast` if the note doesn't share keywords — try `-m deep`; fast mode strips stopwords by design |
| Recall feels noisy on unrelated prompts | raise the floor: `claude-recall.sh -m fast -s 0.2 …`, or lower `-n` |
| First `deep`/`query` is slow | one-time model load into (V)RAM; subsequent calls warm. See [GPU-VULKAN.md](GPU-VULKAN.md) |
| GPU not used (`qmd doctor` says CPU) | see [GPU-VULKAN.md](GPU-VULKAN.md); `--no-gpu` forces CPU intentionally |
| Want it gone | `./uninstall.sh` (your notes under `$MEMORY_DIR` are kept) |

## 6. Uninstall

```bash
./uninstall.sh                  # unmerges hooks, removes the MCP entry, deletes $PREFIX
```

Your memory Markdown is never deleted. JSON backups (`*.bak-qmdstack`) remain if you want to diff.
