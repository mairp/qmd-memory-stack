#!/usr/bin/env node
/**
 * Generate a provisioned Grafana dashboard ("QMD Vector Space") with the projected
 * points baked in INLINE (via the Infinity datasource) — so no static file server or
 * volume mount is needed; only two plugins (Infinity + nline Plotly).
 *
 * Two nline-plotlyjs panels (2D and 3D) read the inline points and color docs by
 * collection / queries by type (open marker = vector top-1 miss), via a panel script.
 *
 * Writes: grafana/qmd-vector-space.json (dashboard) and grafana/datasource-infinity.yml.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = dirname(fileURLToPath(import.meta.url));
const GDIR = resolve(DIR, "grafana");
mkdirSync(GDIR, { recursive: true });
const p3 = JSON.parse(readFileSync(resolve(DIR, "vectors-3d.json"), "utf-8"));

const DS_UID = "qmd-infinity";
// Infinity inline target: serve the full point array as one JSON column-less doc.
const inlineTarget = (refId) => ({
  refId, type: "json", source: "inline", format: "table",
  data: JSON.stringify(p3),
  root_selector: "",
  columns: [
    { selector: "x", text: "x", type: "number" },
    { selector: "y", text: "y", type: "number" },
    { selector: "z", text: "z", type: "number" },
    { selector: "label", text: "label", type: "string" },
    { selector: "kind", text: "kind", type: "string" },
    { selector: "collection", text: "collection", type: "string" },
    { selector: "type", text: "type", type: "string" },
    { selector: "tier_reached", text: "tier_reached", type: "string" },
    { selector: "hit", text: "hit", type: "string" },
  ],
  datasource: { type: "yesoreyeram-infinity-datasource", uid: DS_UID },
});

// Panel script for nline-plotlyjs-panel: builds traces from the data frame.
const panelScript = (is3d) => `
const f = data.series[0];
const get = (n) => { const fld = f.fields.find(x => x.name === n); return fld ? fld.values.toArray ? fld.values.toArray() : fld.values : []; };
const X=get('x'), Y=get('y'), Z=get('z'), L=get('label'), K=get('kind'), C=get('collection'), T=get('type'), H=get('hit');
const COLL={'claude-memory-dir':'#4e79a7','claude-memory-root':'#a0cbe8','openclaw-memory-dir':'#59a14f','openclaw-memory-root':'#8cd17d'};
const TYPE={exact:'#e15759',semantic:'#f28e2b',topical:'#b07aa1',alias:'#76b7b2','cross-domain':'#ff9da7'};
const traces=[]; const is3d=${is3d};
const groups={};
for(let i=0;i<X.length;i++){ const isq=K[i]==='query'; const key=isq?('query: '+T[i]):('doc: '+C[i]); (groups[key]??=[]).push(i); }
for(const [name,idx] of Object.entries(groups)){
  const isq=name.startsWith('query');
  const tr={name, mode:'markers', type:is3d?'scatter3d':'scattergl',
    x:idx.map(i=>X[i]), y:idx.map(i=>Y[i]),
    text:idx.map(i=>L[i]+(isq?('<br>type='+T[i]+' hit='+H[i]):'')), hoverinfo:'text',
    marker:{ size:isq?11:5, opacity:isq?1:0.55,
      color: isq?(TYPE[T[idx[0]]]||'#000'):(COLL[C[idx[0]]]||'#bab0ac'),
      symbol: isq?idx.map(i=>String(H[i])==='false'?'circle-open':'diamond'):'circle',
      line: isq?{width:1.5,color:'#222'}:undefined } };
  if(is3d) tr.z=idx.map(i=>Z[i]);
  traces.push(tr);
}
return { data:traces, layout:{ margin:{l:0,r:0,t:10,b:0}, legend:{itemsizing:'constant'},
  scene:{xaxis:{title:'PC1'},yaxis:{title:'PC2'},zaxis:{title:'PC3'}}, xaxis:{title:'PC1'}, yaxis:{title:'PC2'} } };
`.trim();

const plotlyPanel = (id, title, gridX, is3d) => ({
  id, title, type: "nline-plotlyjs-panel",
  gridPos: { h: 18, w: 12, x: gridX, y: 0 },
  datasource: { type: "yesoreyeram-infinity-datasource", uid: DS_UID },
  targets: [inlineTarget("A")],
  options: { script: panelScript(is3d), onclick: "", layout: {}, config: { displayModeBar: true, responsive: true }, data: [] },
});

const dashboard = {
  uid: "qmd-vector-space",
  title: "QMD Vector Space — memory corpus + benchmark queries",
  tags: ["qmd", "rag", "benchmark"],
  schemaVersion: 39,
  version: 1,
  time: { from: "now-6h", to: "now" },
  panels: [
    { id: 10, type: "text", title: "", gridPos: { h: 3, w: 24, x: 0, y: 0 },
      options: { mode: "markdown", content: "**QMD Vector Space** — docs colored by collection; queries are larger markers by type (open marker = vector top-1 **miss**). PCA of Qwen3-Embedding-0.6B. Left: 2D · Right: 3D (drag to rotate)." } },
    { ...plotlyPanel(1, "2D (PC1×PC2)", 0, false), gridPos: { h: 18, w: 12, x: 0, y: 3 } },
    { ...plotlyPanel(2, "3D (PC1×PC2×PC3)", 12, true), gridPos: { h: 18, w: 12, x: 12, y: 3 } },
  ],
};

writeFileSync(resolve(GDIR, "qmd-vector-space.json"), JSON.stringify(dashboard, null, 2));
writeFileSync(resolve(GDIR, "datasource-infinity.yml"), `apiVersion: 1
datasources:
  - name: QMD-Infinity
    type: yesoreyeram-infinity-datasource
    uid: ${DS_UID}
    access: proxy
    isDefault: false
    jsonData:
      global_queries: []
`);
console.log(`Wrote grafana/qmd-vector-space.json (${p3.length} points inline) and grafana/datasource-infinity.yml`);
