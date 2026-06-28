#!/usr/bin/env node
/**
 * Render vectors-2d.json + vectors-3d.json into a single self-contained, interactive
 * Plotly HTML file (CDN). This is the no-Grafana fallback deliverable: open it in a
 * browser, toggle 2D/3D. Docs are colored by collection; queries are larger markers
 * colored by query type, with an open marker = retrieval MISS (vector top-1).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = dirname(fileURLToPath(import.meta.url));
const p2 = JSON.parse(readFileSync(resolve(DIR, "vectors-2d.json"), "utf-8"));
const p3 = JSON.parse(readFileSync(resolve(DIR, "vectors-3d.json"), "utf-8"));

const COLL_COLOR = {
  "claude-memory-dir": "#4e79a7", "claude-memory-root": "#a0cbe8",
  "openclaw-memory-dir": "#59a14f", "openclaw-memory-root": "#8cd17d",
};
const TYPE_COLOR = {
  exact: "#e15759", semantic: "#f28e2b", topical: "#b07aa1",
  alias: "#76b7b2", "cross-domain": "#ff9da7",
};

// Build Plotly traces: one per collection (docs) + one per query type, for a given dim set.
function traces(points, is3d) {
  const out = [];
  const docColls = [...new Set(points.filter((p) => p.kind === "doc").map((p) => p.collection))];
  for (const coll of docColls) {
    const ps = points.filter((p) => p.kind === "doc" && p.collection === coll);
    out.push(baseTrace(ps, is3d, { name: `doc: ${coll}`, color: COLL_COLOR[coll] ?? "#bab0ac", size: 5, symbol: "circle", opacity: 0.55 }));
  }
  const qTypes = [...new Set(points.filter((p) => p.kind === "query").map((p) => p.type))];
  for (const t of qTypes) {
    const ps = points.filter((p) => p.kind === "query" && p.type === t);
    // open symbol for misses (hit===false), filled for hits
    out.push(baseTrace(ps, is3d, { name: `query: ${t}`, color: TYPE_COLOR[t] ?? "#000", size: 11, symbol: ps.map((p) => p.hit === false ? (is3d ? "circle-open" : "circle-open") : "diamond"), opacity: 1, line: true }));
  }
  return out;
}
function baseTrace(ps, is3d, { name, color, size, symbol, opacity, line }) {
  const t = {
    type: is3d ? "scatter3d" : "scattergl", mode: "markers", name,
    x: ps.map((p) => p.x), y: ps.map((p) => p.y),
    text: ps.map((p) => `${p.label}${p.kind === "query" ? `<br>type=${p.type} hit=${p.hit} tier=${p.tier_reached}` : ""}`),
    hoverinfo: "text",
    marker: { size, color, symbol, opacity, line: line ? { width: 1.5, color: "#222" } : undefined },
  };
  if (is3d) t.z = ps.map((p) => p.z);
  return t;
}

const fig2d = traces(p2, false);
const fig3d = traces(p3, true);
const html = `<!doctype html><html><head><meta charset="utf-8">
<title>QMD Vector Space — memory corpus + benchmark queries</title>
<script src="https://cdn.plot.ly/plotly-2.35.2.min.js"></script>
<style>body{font:14px system-ui;margin:0;background:#fff;color:#222}
header{padding:12px 18px;border-bottom:1px solid #eee}
button{font:inherit;padding:6px 12px;margin-right:8px;cursor:pointer}
#plot{width:100vw;height:calc(100vh - 110px)}
small{color:#666}</style></head>
<body><header>
<h3 style="margin:0 0 4px">QMD Vector Space</h3>
<small>Docs colored by collection; queries are larger markers by type (open marker = vector top-1 MISS). PCA of Qwen3-Embedding-0.6B vectors.</small><br><br>
<button onclick="show(false)">2D</button><button onclick="show(true)">3D</button>
</header><div id="plot"></div>
<script>
const D2=${JSON.stringify(fig2d)}, D3=${JSON.stringify(fig3d)};
function show(is3d){
  const layout={margin:{l:0,r:0,t:10,b:0},legend:{itemsizing:"constant"},
    scene:{xaxis:{title:"PC1"},yaxis:{title:"PC2"},zaxis:{title:"PC3"}},
    xaxis:{title:"PC1"},yaxis:{title:"PC2"}};
  Plotly.react("plot", is3d?D3:D2, layout, {responsive:true});
}
show(false);
</script></body></html>`;

const out = resolve(DIR, "vector-space.html");
writeFileSync(out, html);
console.log(`Wrote ${out} (${p2.length} points)`);
