#!/usr/bin/env node
/**
 * Adaptive escalation simulator for the proposed QMD grading/retry wrapper.
 *
 * Strategy: reuse qmd's OWN store internals (createStore + searchLex/searchVector/
 * search) so the adaptive policy is measured on exactly the same warm code path as
 * `qmd bench` — apples-to-apples latency.
 *
 * Two phases:
 *   1. PROBE PASS (one warm run): for every fixture query, run all three stages
 *      (lex / vec / full-rerank) and record per-stage {top_files, top_score,
 *      latency_ms, scores-vs-expected}. Written to results-stages.json.
 *   2. OFFLINE SIMULATION: replay the grading/retry policy for a sweep of
 *      {floor_lex, floor_vec, max_stages} configs against the captured per-stage
 *      data. Realized latency = sum of the latencies of the stages the policy
 *      actually runs. Written to results-adaptive.json.
 *
 * No collection filter is applied -> every query searches the full index, which
 * also exercises cross-collection routing (Claude memory + OpenClaw mirror).
 *
 * Run AFTER run-baselines.sh, and not concurrently (GPU contention).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const PKG = "/usr/lib/node_modules/@tobilu/qmd/dist";
const { createStore } = await import(`${PKG}/index.js`);
const { scoreResults } = await import(`${PKG}/bench/score.js`);

// The live Claude index (createStore won't fall back to a default to avoid
// accidental writes — pass it explicitly). Overridable via QMD_INDEX_PATH.
const DB_PATH = process.env.QMD_INDEX_PATH ?? "/root/.claude/qmd/xdg-cache/qmd/index.sqlite";

const BENCH_DIR = dirname(fileURLToPath(import.meta.url));
const FIXTURE = resolve(process.argv[2] ?? `${BENCH_DIR}/fixture.json`);
const fixture = JSON.parse(readFileSync(FIXTURE, "utf-8"));

// Floor-sweep configs. Stage order is lex -> vec -> full. A stage "passes" (stops
// escalation) when its top-1 score >= the stage floor. max_stages caps depth.
// Floors chosen around the live wrapper's values (claude-recall.sh: lex 0.1, vec
// 0.15) plus a spread, since BM25/vector score scales differ.
const CONFIGS = [
  { name: "lex-only",        floor_lex: 999,  floor_vec: 999, max_stages: 1 }, // sanity == bm25 baseline
  { name: "wrapper-default", floor_lex: 0.10, floor_vec: 0.15, max_stages: 3 },
  { name: "balanced",        floor_lex: 0.20, floor_vec: 0.35, max_stages: 3 },
  { name: "eager-escalate",  floor_lex: 0.40, floor_vec: 0.50, max_stages: 3 },
  { name: "two-stage",       floor_lex: 0.20, floor_vec: 999, max_stages: 2 }, // never reach full
];

const now = () => Number(process.hrtime.bigint() / 1000n) / 1000; // ms, monotonic

async function runStage(store, kind, query, limit) {
  const t0 = now();
  let raw;
  if (kind === "bm25") raw = await store.searchLex(query, { limit });
  else if (kind === "vector") raw = await store.searchVector(query, { limit });
  else if (kind === "hybrid") raw = await store.search({ query, limit, rerank: false }); // RRF, no rerank
  else raw = await store.search({ query, limit, rerank: true }); // "full"
  const latency_ms = now() - t0;
  // searchLex/searchVector results expose .filepath; search() exposes .file
  const files = raw.map((r) => r.filepath ?? r.file);
  const top_score = raw.length ? raw[0].score : 0;
  return { files, top_score, latency_ms };
}

async function probePass(store) {
  // Warm the models so stage latencies reflect steady state (the MCP server keeps
  // them warm in production). One throwaway call per backend.
  for (const k of ["bm25", "vector", "hybrid", "full"]) await runStage(store, k, "warmup", 5);

  const rows = [];
  for (const q of fixture.queries) {
    const limit = Math.max(q.expected_in_top_k, 10);
    const stages = {};
    for (const kind of ["bm25", "vector", "hybrid", "full"]) {
      const s = await runStage(store, kind, q.query, limit);
      const sc = scoreResults(s.files, q.expected_files, q.expected_in_top_k);
      stages[kind] = {
        top_score: s.top_score,
        latency_ms: s.latency_ms,
        top_files: s.files.slice(0, 10),
        recall_at_3: sc.recall_at_3,
        mrr: sc.mrr,
        f1: sc.f1,
        hit: sc.hits_at_k > 0,
      };
      process.stderr.write(`  ${q.id}/${kind} ${Math.round(s.latency_ms)}ms score=${s.top_score.toFixed(3)} hit=${sc.hits_at_k > 0}\n`);
    }
    rows.push({ id: q.id, type: q.type, query: q.query, expected_files: q.expected_files, stages });
  }
  return rows;
}

// Replay the escalation policy offline against captured per-stage data.
function simulate(rows, cfg) {
  const order = ["bm25", "vector", "full"];
  const floors = { bm25: cfg.floor_lex, vector: cfg.floor_vec, full: -Infinity };
  const per = rows.map((row) => {
    let latency = 0, tier = "bm25", chosen = row.stages.bm25;
    for (let i = 0; i < order.length && i < cfg.max_stages; i++) {
      const k = order[i];
      const st = row.stages[k];
      latency += st.latency_ms;
      tier = k;
      chosen = st;
      if (st.top_score >= floors[k]) break;        // grade passes -> stop
      if (i + 1 >= cfg.max_stages) break;          // hit depth cap
    }
    return {
      id: row.id, type: row.type, tier_reached: tier, latency_ms: latency,
      top_score: chosen.top_score, recall_at_3: chosen.recall_at_3, mrr: chosen.mrr,
      f1: chosen.f1, hit: chosen.hit,
    };
  });
  return { config: cfg, per_query: per, aggregate: aggregate(per) };
}

function mean(xs) { return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0; }
function p90(xs) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(0.9 * s.length))];
}
function aggregate(per) {
  const by = (sel) => ({ recall_at_3: mean(per.map((p) => p.recall_at_3)), mrr: mean(per.map((p) => p.mrr)), f1: mean(per.map((p) => p.f1)) });
  const tiers = per.reduce((m, p) => ((m[p.tier_reached] = (m[p.tier_reached] || 0) + 1), m), {});
  const byType = {};
  for (const p of per) (byType[p.type] ??= []).push(p);
  const perType = Object.fromEntries(Object.entries(byType).map(([t, ps]) => [t, { n: ps.length, recall_at_3: mean(ps.map((x) => x.recall_at_3)), mrr: mean(ps.map((x) => x.mrr)) }]));
  return {
    n: per.length,
    quality: by(),
    latency_mean_ms: mean(per.map((p) => p.latency_ms)),
    latency_p90_ms: p90(per.map((p) => p.latency_ms)),
    escalation_rate: per.filter((p) => p.tier_reached !== "bm25").length / per.length,
    reached_full_rate: per.filter((p) => p.tier_reached === "full").length / per.length,
    tier_counts: tiers,
    per_type: perType,
  };
}

// Aggregate the per-stage probe data into fixed-backend baselines (bm25/vector/
// hybrid/full) — same numbers `qmd bench` would report, from the same warm pass.
function baselineFor(rows, kind) {
  const per = rows.map((r) => ({ type: r.type, ...r.stages[kind] }));
  const byType = {};
  for (const p of per) (byType[p.type] ??= []).push(p);
  return {
    n: per.length,
    quality: { recall_at_3: mean(per.map((p) => p.recall_at_3)), mrr: mean(per.map((p) => p.mrr)), f1: mean(per.map((p) => p.f1)) },
    latency_mean_ms: mean(per.map((p) => p.latency_ms)),
    latency_p90_ms: p90(per.map((p) => p.latency_ms)),
    per_type: Object.fromEntries(Object.entries(byType).map(([t, ps]) => [t, { n: ps.length, recall_at_3: mean(ps.map((x) => x.recall_at_3)), mrr: mean(ps.map((x) => x.mrr)) }])),
  };
}

const store = await createStore({ dbPath: DB_PATH });
const stageRows = await probePass(store);
await store.close();

const baselines = Object.fromEntries(["bm25", "vector", "hybrid", "full"].map((k) => [k, baselineFor(stageRows, k)]));
writeFileSync(`${BENCH_DIR}/results-baselines.json`, JSON.stringify({ fixture: FIXTURE, backends: baselines }, null, 2));
writeFileSync(`${BENCH_DIR}/results-stages.json`, JSON.stringify({ fixture: FIXTURE, rows: stageRows }, null, 2));
const adaptive = CONFIGS.map((cfg) => simulate(stageRows, cfg));
writeFileSync(`${BENCH_DIR}/results-adaptive.json`, JSON.stringify({ fixture: FIXTURE, configs: adaptive }, null, 2));

console.log("Wrote results-stages.json and results-adaptive.json");
for (const a of adaptive) {
  const s = a.aggregate;
  console.log(`${a.config.name.padEnd(16)} R@3=${s.quality.recall_at_3.toFixed(3)} MRR=${s.quality.mrr.toFixed(3)} mean=${Math.round(s.latency_mean_ms)}ms esc=${(s.escalation_rate * 100).toFixed(0)}% full=${(s.reached_full_rate * 100).toFixed(0)}%`);
}
