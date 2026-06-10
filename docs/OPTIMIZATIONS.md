# Optimizations & benchmarks

A changelog of every tuning decision in this stack, why it was made, and the measured numbers — so the
choices in `claude-recall.sh` and `index.yml` aren't mysterious. All measured on the reference host:
Intel Core Ultra 7 155H, Arc iGPU (Xe-LPG), 96 GB DDR5-5600, CPU-only qmd then Vulkan.

## 1. Local-model RAG instead of cloud embeddings

The model provider in use (Core42 Compass, gpt-5) exposes **no `/embeddings` endpoint**, so retrieval
had to be local. qmd with local GGUF models solves this and keeps everything offline/private:
`Qwen3-Embedding-0.6B` (embed) · `qmd-query-expansion-1.7B` (expansion) · `Qwen3-Reranker-0.6B` (rerank).

## 2. Three recall modes, reranker kept off the hot path

CPU-only latencies drove a hard split:

| Mode | Engine | CPU latency |
|------|--------|-------------|
| `fast` | BM25 (`qmd search`), no model | **~0.4s** |
| `deep` | vector-only (`query 'vec:…' --no-rerank`) | **~5s** |
| `query`| full hybrid (expansion + rerank) | **~110–160s** |

The always-on auto-inject hook uses **only `fast`** — it loads no model, so a prompt is never gated on
model latency. The reranker/expansion (slow on CPU) live only in on-demand paths.

## 3. `fast` must normalize the query (BM25 footgun)

Feeding a raw natural-language prompt to BM25 failed badly:

- `"how is the openclaw gateway exposed?"` → **0 results**. FTS5 uses implicit AND across tokens, and
  stopwords/`?` (`how`, `is`, `the`) match nothing → the whole query matches nothing.
- `"what is 2+2?"` → returned **dreaming-log noise** at score ~0.58.

Fix: normalize before searching (lowercase, strip punctuation, drop a stopword list), then apply a
min-score floor. After normalization:

| Query | Normalized | Top score |
|-------|-----------|-----------|
| how is the openclaw gateway exposed? | `openclaw gateway exposed` | 0.75 ✓ |
| tell me about the digital twin career bot | `digital twin career bot` | 0.89 ✓ |
| what is 2+2? | `2 2` | 0.00 → floored out ✓ |

Floor = 0.1 for `fast` (noise sits at ~0.0, real hits ≥0.16). Tunable via `-s`.

## 4. `deep` uses `vec:`-only, NOT `vsearch`

`qmd vsearch` *looks* like "just vectors" but **bakes in the 1.7B expansion model** → ~60s on CPU. A
structured single-line `query 'vec: …' --no-rerank` is pure embedding + vector search:

| Approach | CPU latency | Top hit |
|----------|-------------|---------|
| `vsearch "…"` | ~60s | good |
| `query 'vec: …' --no-rerank` | **~5s** | 1.000 (correct doc) |

So `deep` = the latter. Same quality vectors, 12× faster, no expansion model.

## 5. GPU offload (Vulkan on the Arc iGPU) — the big one

Enabling Vulkan (just `apt install mesa-vulkan-drivers`; qmd already ships the Vulkan backend, auto-detected):

| Path | CPU | Vulkan (Arc) | Change |
|------|-----|--------------|--------|
| `query` (1.7B expansion + reranker) | **110.7s** | **5.7s** | **~19×** |
| `deep` (single-query embed) | 4.4s | ~6s | slightly *slower* |
| `fast` (BM25, no model) | 0.4s | 0.4s | unchanged |

Bigger than the "2–4×" rule-of-thumb because expansion+rerank is parallel prompt-processing/matmul
(GPU-friendly), not bandwidth-bound token generation. `deep` got *slightly slower* because embedding one
short query is tiny work — dominated by the per-call cost of loading the model into GPU memory.

## 6. The new floor: per-call model load (~5–6s)

Post-GPU, `deep` (~6s) and `query` (~5.7s) landed at nearly the same time — both bottlenecked on
**loading models into VRAM per process**, not on search. qmd spawns a fresh process per query, so that
cost is paid every time. The fix is to keep models **warm** in a persistent process.

**Measured** — driving the registered `qmd` MCP server (one process) over stdio with three consecutive
vector queries:

| Query | Latency |
|-------|---------|
| #1 (cold — loads model into the process) | **4.04s** |
| #2 (warm) | **0.23s** |
| #3 (warm) | **0.27s** |

So the MCP server **is warm**: ~0.25s repeat queries, ~16× faster than the cold per-call CLI. The
optimization therefore needs **no extra infrastructure** — just route on-demand deep/semantic recall
through the `qmd` MCP tools (warm within a session) rather than spawning `claude-recall.sh` fresh each
time. A standalone `qmd mcp --http --daemon` would only add cross-session warmth / sharing with OpenClaw
and a process to supervise; skipped as unnecessary here. This connects to the RAM model (see
[GPU-VULKAN.md](GPU-VULKAN.md)): warm = ~2.4 GB resident while the process lives; cold = 0 idle but you
pay the load each call. With GPU present, `claude-recall.sh -m deep` also upgrades to full-hybrid
quality (gated by the `.gpu` flag).

## 7. RAM allocation is on-demand, not fixed

iGPU "VRAM" is shared system RAM. Only **128 MB** is a fixed BIOS reservation (`i915 stolen-local`);
everything else is allocated on demand and reclaimable. The reported ~47 GB "VRAM" is a soft ceiling,
not a reservation. So enabling GPU offload doesn't permanently consume half your RAM — only the loaded
models do, and only while loaded.

## Reproduce

```bash
P=$HOME/.claude/qmd
time "$P/claude-recall.sh" -m deep  "<topic>"
time "$P/claude-recall.sh" -m query "<topic>"
XDG_CACHE_HOME=$P/xdg-cache XDG_CONFIG_HOME=$P/xdg-config qmd doctor   # CPU vs "GPU vulkan"
free -h                                                                # resident RAM while warm vs idle
```
