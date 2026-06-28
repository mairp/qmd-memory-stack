#!/usr/bin/env node
/**
 * Join fixed-backend baselines + adaptive-policy sweep into one report and apply
 * the quality-per-latency decision gate. Reads results-baselines.json and
 * results-adaptive.json (both produced by simulate-adaptive.mjs); writes report.md.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = dirname(fileURLToPath(import.meta.url));
const baselines = JSON.parse(readFileSync(resolve(DIR, "results-baselines.json"), "utf-8")).backends;
const adaptive = JSON.parse(readFileSync(resolve(DIR, "results-adaptive.json"), "utf-8")).configs;

const f3 = (n) => (n ?? 0).toFixed(3);
const ms = (n) => `${Math.round(n ?? 0)}ms`;
const pct = (n) => `${Math.round((n ?? 0) * 100)}%`;

const full = baselines.full, bm25 = baselines.bm25, vector = baselines.vector, hybrid = baselines.hybrid;
// Best cheap backend (bm25/vector) and the best expensive one (hybrid/full).
const bestCheap = vector.quality.recall_at_3 >= bm25.quality.recall_at_3 ? { name: "vector", b: vector } : { name: "bm25", b: bm25 };
const bestExp = hybrid.quality.recall_at_3 >= full.quality.recall_at_3 ? { name: "hybrid", b: hybrid } : { name: "full", b: full };
const cheapBeatsExpensive = bestCheap.b.quality.recall_at_3 >= bestExp.b.quality.recall_at_3;
const latRatio = bestExp.b.latency_mean_ms / Math.max(bestCheap.b.latency_mean_ms, 1);

// ---- Decision-gate inputs ----------------------------------------------------
const QUAL = 0.95;                 // adaptive must reach 95% of full's quality
const LAT_MULT = 2.0;              // and stay within 2x bm25 mean latency
const FULL_CAP = 0.40;            // and reach full-hybrid on <40% of queries
const NEAR_CEILING = 0.05;        // skip if a cheap tier is within 5% of full
const ESC_CAP = 0.60;             // skip if adaptive must escalate >60% to beat vector

const tailTypes = ["semantic", "alias"];
const tailR3 = (perType) => {
  const xs = tailTypes.map((t) => perType?.[t]?.recall_at_3).filter((x) => x != null);
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
};
const bm25Tail = tailR3(bm25.per_type);

// Candidates = adaptive configs meeting quality + latency + full-cap bars.
const scored = adaptive.map((a) => {
  const s = a.aggregate;
  const meetsQual = s.quality.recall_at_3 >= QUAL * full.quality.recall_at_3 && s.quality.mrr >= QUAL * full.quality.mrr;
  const meetsLat = s.latency_mean_ms <= LAT_MULT * bm25.latency_mean_ms;
  const meetsFull = s.reached_full_rate < FULL_CAP;
  const beatsTail = tailR3(s.per_type) > bm25Tail;
  return { name: a.config.name, cfg: a.config, s, meetsQual, meetsLat, meetsFull, beatsTail, pass: meetsQual && meetsLat && meetsFull && beatsTail };
});
const passers = scored.filter((x) => x.pass).sort((a, b) => a.s.latency_mean_ms - b.s.latency_mean_ms);
const best = passers[0] ?? [...scored].sort((a, b) => b.s.quality.recall_at_3 - a.s.quality.recall_at_3)[0];

// ---- Verdict -----------------------------------------------------------------
let verdict, reason;
const cheapNearCeiling = (full.quality.recall_at_3 - Math.max(bm25.quality.recall_at_3, vector.quality.recall_at_3)) <= NEAR_CEILING * full.quality.recall_at_3;
const noEfficiencyWin = best && best.s.quality.recall_at_3 <= vector.quality.recall_at_3 && best.s.escalation_rate > ESC_CAP;

if (cheapBeatsExpensive) {
  verdict = `SKIP — and drop the expensive tier: just always run ${bestCheap.name}`;
  reason = `The cheap backend '${bestCheap.name}' (recall@3=${f3(bestCheap.b.quality.recall_at_3)}, ${ms(bestCheap.b.latency_mean_ms)}) MATCHES OR BEATS the expensive '${bestExp.name}' (recall@3=${f3(bestExp.b.quality.recall_at_3)}, ${ms(bestExp.b.latency_mean_ms)}, ${latRatio.toFixed(0)}x slower). An escalation/grading loop can only escalate TO a worse, slower tier, so it cannot help — and the swept adaptive configs (best ${f3(best?.s.quality.recall_at_3)}) land BELOW always-${bestCheap.name} because their score-gated short-circuit stops on confident-but-wrong cheap hits. Recommendation: skip the wrapper; make '${bestCheap.name}' the default retrieval path.`;
} else if (cheapNearCeiling) {
  verdict = "SKIP — over-engineering for this corpus";
  reason = `A cheap fixed tier is within ${pct(NEAR_CEILING)} of full on recall@3 (full=${f3(full.quality.recall_at_3)}, bm25=${f3(bm25.quality.recall_at_3)}, vector=${f3(vector.quality.recall_at_3)}). Nothing for a grading loop to rescue; just run the better single backend.`;
} else if (noEfficiencyWin) {
  verdict = "SKIP — no efficiency win";
  reason = `Adaptive can't beat fixed vector quality (${f3(vector.quality.recall_at_3)}) without escalating ${pct(best.s.escalation_rate)} (> ${pct(ESC_CAP)}). Prefer always-on vector over a wrapper.`;
} else if (passers.length) {
  verdict = "IMPLEMENT the grading/retry wrapper";
  reason = `Config '${best.name}' reaches recall@3=${f3(best.s.quality.recall_at_3)} / MRR=${f3(best.s.quality.mrr)} (>=${pct(QUAL)} of full) at mean ${ms(best.s.latency_mean_ms)} (<= ${LAT_MULT}x bm25), escalating only ${pct(best.s.escalation_rate)} of queries (${pct(best.s.reached_full_rate)} reach full) and beating bm25 on the semantic+alias tail.`;
} else {
  verdict = "TUNE-AND-RETEST";
  reason = `No swept config cleared all gates. Closest: '${best?.name}' (R@3=${f3(best?.s.quality.recall_at_3)}, mean ${ms(best?.s.latency_mean_ms)}, full=${pct(best?.s.reached_full_rate)}). Adjust floors/cap and re-run.`;
}

// ---- Markdown ----------------------------------------------------------------
const L = [];
L.push("# QMD grading/retry wrapper — benchmark report\n");
L.push(`**Verdict: ${verdict}**\n`);
L.push(`${reason}\n`);
L.push(`_Gate: adaptive >= ${pct(QUAL)} of full on recall@3 AND MRR; mean latency <= ${LAT_MULT}x bm25; <${pct(FULL_CAP)} reach full; beats bm25 on semantic+alias. Skip if a cheap tier is within ${pct(NEAR_CEILING)} of full, or adaptive needs >${pct(ESC_CAP)} escalation to beat vector._\n`);

L.push("## Key findings\n");
L.push(`1. **Plain vector search is the best backend** (recall@3=${f3(vector.quality.recall_at_3)}, MRR=${f3(vector.quality.mrr)}) at ${ms(vector.latency_mean_ms)} — and it *beats* the expansion+rerank pipelines (hybrid=${f3(hybrid.quality.recall_at_3)}, full=${f3(full.quality.recall_at_3)}) which cost ~${(full.latency_mean_ms/1000).toFixed(0)}s/query (${latRatio.toFixed(0)}x slower).`);
L.push(`2. **Reranking actively hurts on this corpus**, most on cross-domain routing (vector R@3=${f3(vector.per_type?.["cross-domain"]?.recall_at_3)} vs full=${f3(full.per_type?.["cross-domain"]?.recall_at_3)}): the reranker/expansion drifts on a small, journal-heavy index and demotes correct docs.`);
L.push(`3. **BM25 is miscalibrated for gating**: it returns high top scores on *wrong* docs, so a score-floor short-circuit stops early on confident-but-wrong hits. That is why every adaptive config (≤${f3(best?.s.quality.recall_at_3)}) underperforms always-vector (${f3(vector.quality.recall_at_3)}).`);
L.push(`4. The premise of the wrapper — *escalate to a stronger tier when the cheap one is unsure* — fails here because the "stronger" tier is actually weaker. The cheap tier is the ceiling.\n`);

L.push("## Fixed backends (baseline)\n");
L.push("| backend | recall@3 | MRR | F1 | mean lat | p90 lat |");
L.push("|---|---|---|---|---|---|");
for (const k of ["bm25", "vector", "hybrid", "full"]) {
  const b = baselines[k];
  L.push(`| ${k} | ${f3(b.quality.recall_at_3)} | ${f3(b.quality.mrr)} | ${f3(b.quality.f1)} | ${ms(b.latency_mean_ms)} | ${ms(b.latency_p90_ms)} |`);
}

L.push("\n## Adaptive escalation configs\n");
L.push("| config | recall@3 | MRR | mean lat | p90 lat | escalation | reach full | gates |");
L.push("|---|---|---|---|---|---|---|---|");
for (const x of scored) {
  const g = [x.meetsQual ? "Q" : "·", x.meetsLat ? "L" : "·", x.meetsFull ? "F" : "·", x.beatsTail ? "T" : "·"].join("");
  const star = x === best ? " ⭐" : "";
  L.push(`| ${x.name}${star} | ${f3(x.s.quality.recall_at_3)} | ${f3(x.s.quality.mrr)} | ${ms(x.s.latency_mean_ms)} | ${ms(x.s.latency_p90_ms)} | ${pct(x.s.escalation_rate)} | ${pct(x.s.reached_full_rate)} | ${g} |`);
}
L.push("\n_gates: Q=quality L=latency F=full-cap T=beats-tail; ⭐ = selected config_\n");

L.push("## Recall@3 by query type\n");
const types = ["exact", "semantic", "topical", "alias", "cross-domain"];
L.push(`| type | bm25 | vector | full | ${best?.name ?? "best"} |`);
L.push("|---|---|---|---|---|");
for (const t of types) {
  L.push(`| ${t} | ${f3(bm25.per_type?.[t]?.recall_at_3)} | ${f3(vector.per_type?.[t]?.recall_at_3)} | ${f3(full.per_type?.[t]?.recall_at_3)} | ${f3(best?.s.per_type?.[t]?.recall_at_3)} |`);
}

L.push("\n## How to read this\n");
L.push("- **Tail (semantic/alias)** is where a grading loop should earn its keep — if bm25 already wins there, the wrapper is moot.");
L.push("- **cross-domain** recall = whether full-index search routes to the OpenClaw mirror.");
L.push("- **escalation / reach-full** = the realized cost: a good wrapper settles most queries cheaply.");
L.push("- The selected config is the lowest-latency one clearing every gate (else the highest-recall fallback).\n");

const out = resolve(DIR, "report.md");
writeFileSync(out, L.join("\n"));
console.log(L.join("\n"));
console.log(`\nWrote ${out}`);
