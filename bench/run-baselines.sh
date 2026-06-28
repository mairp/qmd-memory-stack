#!/usr/bin/env bash
# Run qmd's built-in benchmark across all 4 backends (bm25/vector/hybrid/full)
# against the gold fixture, capturing per-query metrics as JSON.
# Fail-open philosophy not required here (this is an offline eval, not a hot path),
# but we keep it dependency-light: qmd + the XDG env, no jq.
set -euo pipefail

export XDG_CACHE_HOME=/root/.claude/qmd/xdg-cache
export XDG_CONFIG_HOME=/root/.claude/qmd/xdg-config

BENCH_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FIXTURE="${1:-$BENCH_DIR/fixture.json}"
OUT="${2:-$BENCH_DIR/results-baselines.json}"

echo "Fixture:  $FIXTURE"
echo "Output:   $OUT"

# Warm the models (MCP server keeps them in VRAM in production; here we pay one
# cold load up front so the recorded latencies reflect warm steady-state).
echo "Warming embedding/rerank models..."
qmd query "warmup" -n 1 --format json >/dev/null 2>&1 || true

echo "Running qmd bench (bm25, vector, hybrid, full)..."
qmd bench "$FIXTURE" --json > "$OUT"

echo "Done. Wrote $(wc -c < "$OUT") bytes to $OUT"
