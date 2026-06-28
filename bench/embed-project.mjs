#!/usr/bin/env node
/**
 * Project the memory corpus + benchmark queries into 2D/3D for a Grafana scatter.
 *
 * - Doc points: embedded with the SAME Qwen3-Embedding-0.6B model that built the
 *   index (recomputed rather than sliced out of sqlite-vec's chunk format; same
 *   model -> same vector space). One point per active document.
 * - Query points: each fixture query embedded with the query-side prompt template,
 *   placed in the same space, colored by the escalation TIER it needed under the
 *   chosen adaptive config (from results-adaptive.json) and hit/miss.
 * - Projection: L2-normalize (cosine geometry) -> classical PCA via the Gram trick
 *   (N<<D, so eigendecompose the N x N Gram matrix) -> 2D and 3D coordinates.
 *
 * Output: vectors-2d.json, vectors-3d.json (point arrays for the Infinity datasource).
 * Run AFTER simulate-adaptive.mjs (needs results-adaptive.json) and not concurrently
 * with it (GPU contention). Set QMD_EMBED_MODEL to the index's model.
 */
import Database from "/usr/lib/node_modules/@tobilu/qmd/node_modules/better-sqlite3/lib/index.js";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const LLM = "/usr/lib/node_modules/@tobilu/qmd/dist/llm.js";
const { getDefaultLlamaCpp, formatQueryForEmbedding, formatDocForEmbedding, resolveEmbedModel } = await import(LLM);

const DIR = dirname(fileURLToPath(import.meta.url));
const DB_PATH = process.env.QMD_INDEX_PATH ?? "/root/.claude/qmd/xdg-cache/qmd/index.sqlite";
const VIZ_CONFIG = process.env.VIZ_CONFIG ?? "wrapper-default"; // which adaptive config to color by
const DOC_CHARS = 2000; // truncate doc bodies for a representative embedding

const model = resolveEmbedModel();
const llm = getDefaultLlamaCpp();
const embed = async (text, isQuery) => {
  const formatted = isQuery ? formatQueryForEmbedding(text, model) : formatDocForEmbedding(text, undefined, model);
  const r = await llm.embed(formatted, { model, isQuery });
  return r?.embedding ?? null;
};

// ---- gather doc + query points ----------------------------------------------
const db = new Database(DB_PATH, { readonly: true });
const docs = db.prepare(`
  SELECT d.collection, d.path, d.title, c.doc AS body
  FROM documents d JOIN content c ON c.hash = d.hash
  WHERE d.active = 1 ORDER BY d.collection, d.path`).all();
db.close();

// fixture queries + per-query tier/hit under the chosen config
const fixture = JSON.parse(readFileSync(resolve(DIR, "fixture.json"), "utf-8"));
const adaptive = JSON.parse(readFileSync(resolve(DIR, "results-adaptive.json"), "utf-8")).configs;
const cfg = adaptive.find((a) => a.config.name === VIZ_CONFIG) ?? adaptive[0];
const tierById = Object.fromEntries(cfg.per_query.map((p) => [p.id, p]));
// hit/miss is reported for the VECTOR backend (the recommended path per the report),
// not the adaptive config — so the picture matches the recommendation.
const stages = JSON.parse(readFileSync(resolve(DIR, "results-stages.json"), "utf-8")).rows;
const vecHitById = Object.fromEntries(stages.map((r) => [r.id, r.stages.vector.hit]));

const points = [];
const vectors = [];
console.error(`Embedding ${docs.length} docs...`);
for (const d of docs) {
  const v = await embed(`${d.title}\n${(d.body ?? "").slice(0, DOC_CHARS)}`, false);
  if (!v) continue;
  vectors.push(v);
  points.push({ label: `${d.collection}/${d.path}`, kind: "doc", collection: d.collection, type: "doc", tier_reached: "", hit: null });
}
console.error(`Embedding ${fixture.queries.length} queries...`);
for (const q of fixture.queries) {
  const v = await embed(q.query, true);
  if (!v) continue;
  const t = tierById[q.id] ?? {};
  vectors.push(v);
  points.push({ label: q.id, kind: "query", collection: "query", type: q.type, tier_reached: t.tier_reached ?? "", hit: vecHitById[q.id] ?? null });
}

// ---- PCA via the Gram trick (N x N), cosine geometry -------------------------
const N = vectors.length, D = vectors[0].length;
// L2-normalize
for (const v of vectors) { let n = Math.hypot(...v) || 1; for (let i = 0; i < D; i++) v[i] /= n; }
// center per dimension
const mean = new Float64Array(D);
for (const v of vectors) for (let i = 0; i < D; i++) mean[i] += v[i] / N;
for (const v of vectors) for (let i = 0; i < D; i++) v[i] -= mean[i];
// Gram matrix G = X X^T  (N x N)
const G = Array.from({ length: N }, () => new Float64Array(N));
for (let i = 0; i < N; i++) for (let j = i; j < N; j++) {
  let s = 0; const a = vectors[i], b = vectors[j];
  for (let k = 0; k < D; k++) s += a[k] * b[k];
  G[i][j] = G[j][i] = s;
}
// top-3 eigenpairs via power iteration + deflation
function topEig(M, n, iters = 300) {
  let v = new Float64Array(n).map((_, i) => Math.sin(i + 1)); // deterministic seed
  let norm = Math.hypot(...v); for (let i = 0; i < n; i++) v[i] /= norm;
  let lambda = 0;
  for (let it = 0; it < iters; it++) {
    const w = new Float64Array(n);
    for (let i = 0; i < n; i++) { let s = 0; const row = M[i]; for (let j = 0; j < n; j++) s += row[j] * v[j]; w[i] = s; }
    norm = Math.hypot(...w) || 1; for (let i = 0; i < n; i++) w[i] /= norm;
    lambda = norm; v = w;
  }
  return { vec: v, val: lambda };
}
function deflate(M, n, { vec, val }) {
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) M[i][j] -= val * vec[i] * vec[j];
}
const comps = [];
const Gw = G.map((r) => Float64Array.from(r));
for (let c = 0; c < 3; c++) { const e = topEig(Gw, N); comps.push(e); deflate(Gw, N, e); }
// principal coordinate for point i, component c = sqrt(val_c) * vec_c[i]
const coord = (c) => comps[c].vec.map((x) => x * Math.sqrt(Math.max(comps[c].val, 0)));
const C = [coord(0), coord(1), coord(2)];

const out2d = points.map((p, i) => ({ ...p, x: C[0][i], y: C[1][i] }));
const out3d = points.map((p, i) => ({ ...p, x: C[0][i], y: C[1][i], z: C[2][i] }));
writeFileSync(resolve(DIR, "vectors-2d.json"), JSON.stringify(out2d, null, 2));
writeFileSync(resolve(DIR, "vectors-3d.json"), JSON.stringify(out3d, null, 2));
console.log(`Wrote vectors-2d.json / vectors-3d.json  (${points.length} points: ${docs.length} docs + ${fixture.queries.length} queries, colored by '${cfg.config.name}')`);
