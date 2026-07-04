# Architecture

## The problem

Claude Code's built-in memory loads `MEMORY.md` wholesale into context each session — fine while small,
but it doesn't scale, has no retrieval, and duplicates whatever a co-resident agent (OpenClaw) already
knows. This stack adds **retrieval-augmented, hierarchical memory** on top, sharing one local search
engine (`qmd`) and one set of local embedding models.

## Memory hierarchy

```
L1  MEMORY.md            always loaded by Claude Code. A LEAN index: one bullet per fact, grouped under
                         ## topic headings, each linking to a leaf file. Push detail down to L2; keep
                         only the pointer here so the always-loaded prefix stays small and cache-stable.

L2  <topic>/<slug>.md    leaf files (infra/, projects/, …). NOT loaded by default — retrieved on demand
                         via RAG. YAML frontmatter (name, description, metadata.type).

L3  sessions/*.md        optional long-form transcripts/dumps. Off by default (noise in fast recall).
```

`qmd`'s `**/*.md` glob indexes nested directories, so growing the hierarchy needs no config change.

## The qmd index

A per-agent SQLite index (FTS5 for BM25 + `sqlite-vec` for vectors), built from
`$PREFIX/xdg-config/qmd/index.yml`. Collections:

- `claude-memory-root` (`MEMORY.md`) and `claude-memory-dir` (`**/*.md`) — **read/write**, your memory.
- `openclaw-memory-root` / `openclaw-memory-dir` — **read-only** view of OpenClaw's workspace, so Claude
  can recall what OpenClaw knows. This is a *separate* index that only ever reads OpenClaw's files; it
  never touches OpenClaw's own index, schema, or "dreaming" consolidation. (One-way by default;
  `--with-openclaw` adds the reverse read-only collection into OpenClaw's index.)

Models (local GGUF, shared with OpenClaw via a `models` symlink):
`embed` = Qwen3-Embedding-0.6B · `generate` = qmd-query-expansion-1.7B · `rerank` = Qwen3-Reranker-0.6B.

## Recall modes (`claude-recall.sh`)

All modes are **fail-open** (hard `timeout`, swallow errors, always `exit 0`, capped ~1.8 KB output).

| Mode | Engine | Latency (CPU / Arc GPU) | Used by |
|------|--------|--------------------------|---------|
| `fast` | BM25 (`qmd search`), **no model** | ~0.4s / ~0.4s | the UserPromptSubmit hook (every prompt) |
| `deep` | vector-only (`query 'vec:…' --no-rerank`) | ~5s / ~6s | on-demand (Claude via Bash) |
| `query`| full hybrid (expansion + rerank) | ~110s / ~6s | explicit deep dives; great once GPU is on |

Two non-obvious choices, both forced by CPU-era testing (see [OPTIMIZATIONS.md](OPTIMIZATIONS.md)):

1. **`fast` normalizes the query** (lowercase, strip punctuation + stopwords) and applies a min-score
   floor. Raw natural-language questions otherwise return *nothing* under FTS5 AND-semantics (every
   token must match), while junk tokens score ~0. Normalization turns "how is the gateway exposed?" into
   "gateway exposed" and the floor drops the ~0 noise.
2. **`deep` uses a structured `vec:`-only query, not `vsearch`.** `vsearch` bakes in the 1.7B expansion
   model (~60s on CPU); a `vec:`-only document with `--no-rerank` is pure embedding + vector search (~5s).
   When a GPU is present, `deep` upgrades to full hybrid (better recall, now cheap) via the `.gpu` flag.

## Integration points (Claude Code)

- **UserPromptSubmit hook** → `hook-userpromptsubmit.sh` → `claude-recall.sh -m fast`. Reads `.prompt`
  from the hook's stdin JSON (via `node`), injects a `<memory-recall>` block as additional context.
  Harness `timeout: 10`, script internal `timeout 6` — two layers; always non-blocking.
- **MCP server** `qmd` (in `~/.claude.json`) → `qmd mcp` with the stack's XDG env + a 200s per-call
  timeout, exposing `query/get/multi_get/status` for native on-demand deep recall.
- **SessionStart hook** → refresh the cached GPU flag, then background `reindex.sh`.
- **PostToolUse(Write|Edit) hook** → if the edited path is under the memory dir, background `reindex.sh`.
- **`reindex.sh`** = `qmd update && qmd embed`, guarded by `flock -n` so concurrent triggers don't pile up.

## Caching (honest scope)

Claude Code ↔ Anthropic API prompt caching is automatic — there is no proxy knob to "implement" here.
The levers this design actually pulls: keep the always-loaded L1 prefix **lean and stable** (so the
cached context prefix is reused), and **retrieve detail on demand** rather than dumping everything into
context. Per-prompt injected recall lands *after* the cached prefix, so it doesn't invalidate the cache.

## Portability

- `$PREFIX` (install dir), `$MEMORY_DIR` (Claude auto-memory dir), `$OPENCLAW_WS` are all variables.
- The Claude memory dir is `~/.claude/projects/<encoded-cwd>/memory`, where the project path is encoded
  by replacing `/` with `-`. The installer derives it from `$PWD` (override with `--memory-dir`).
- All JSON edits use `node` (no `jq` dependency) and are idempotent (re-running won't duplicate hooks or
  MCP entries). GPU enablement is fail-open: if it can't be verified, the stack runs on CPU.

## Shared fleet gateway (multi-agent, on mairp)

The per-session model above gives *Claude Code* its own warm-per-session stdio `qmd mcp`. On the
mairp host a second, complementary layer makes one qmd index **shared, always-on, and writable**
across *every* coding harness — Claude/bebop, `pi`, OpenClaw, and third-party CLIs. It does not
replace the per-session setup; agents opt in.

- **One warm process, shared.** `qmd-gateway.service` keeps a single `qmd mcp` alive behind an
  `mcp-proxy` SSE bridge on `:8190` (loopback + wg0 only). Instead of N cold stdio spawns, every
  agent queries the same warm index. Config: `/root/qmd-shared/xdg-config/qmd/index.yml`.
- **Writable cross-agent memory.** A new `fleet-ops` collection (`/root/fleet-memory/**`) is
  **read/write** — any agent persists a fact with `qmd-remember.sh`, and all agents recall it.
  The `claude-memory-*` and `openclaw-memory-*` collections remain one-way read shares here.
- **Attach paths differ by client.** MCP clients (Claude/bebop) point their `qmd` MCP entry at
  `:8190/sse`. Clients without a built-in MCP client (`pi`, generic CLIs) use the bash path:
  `recall.sh` (read) + `qmd-remember.sh` (write), wired via a `qmd-recall` skill.
- **Recall reuses this repo's logic.** `recall.sh` is `claude-recall.sh` generalized to the shared
  XDG; the vec-only `deep` default follows the benchmark verdict (vector beats hybrid+rerank here).

Full details and the attach matrix live in `/root/qmd-gateway/README.md`. This repo remains the
source of the recall/reindex script logic and the install/hook wiring both layers build on.
