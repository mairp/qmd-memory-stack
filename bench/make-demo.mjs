#!/usr/bin/env node
/**
 * Emit render-frame.html (param-driven Plotly renderer) + frameplan.json (storyboard)
 * for the dark-theme demo capture. URL params:
 *   ?mode=2d
 *   ?mode=3d&deg=<0..359>&zoom=<0.5..2.5>&label=<point label to call out>
 * 3D is projected to SVG ourselves (headless WebGL is unreliable): orbit around PC3,
 * tilt, depth-scaled markers; `zoom` scales the view; `label` adds a click-style
 * annotation arrow on the named doc/query. Uses local vendor/plotly.min.js (no network).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = dirname(fileURLToPath(import.meta.url));
const P2 = JSON.parse(readFileSync(resolve(DIR, "vectors-2d.json"), "utf-8"));
const P3 = JSON.parse(readFileSync(resolve(DIR, "vectors-3d.json"), "utf-8"));

const html = `<!doctype html><html><head><meta charset="utf-8">
<script src="vendor/plotly.min.js"></script>
<style>html,body{margin:0;background:#111217}#p{width:1000px;height:660px}
#cap{position:absolute;left:18px;top:12px;font:600 18px system-ui;color:#d8d9da;z-index:5}
#sub{position:absolute;left:18px;top:36px;font:13px system-ui;color:#8e8e8e;z-index:5}</style></head>
<body><div id="cap">QMD Vector Space</div><div id="sub"></div><div id="p"></div>
<script>
const P2=${JSON.stringify(P2)}, P3=${JSON.stringify(P3)};
const COLL={'claude-memory-dir':'#4e79a7','claude-memory-root':'#a0cbe8','openclaw-memory-dir':'#59a14f','openclaw-memory-root':'#8cd17d'};
const TYPE={exact:'#e15759',semantic:'#f28e2b',topical:'#b07aa1',alias:'#76b7b2','cross-domain':'#ff9da7'};
const q=new URLSearchParams(location.search), mode=q.get('mode')||'2d';
const deg=+(q.get('deg')||0), zoom=+(q.get('zoom')||1), label=q.get('label')||'';
const cap=document.getElementById('cap'), sub=document.getElementById('sub');
const common={showlegend:true,legend:{itemsizing:'constant',font:{size:11,color:'#ccccdc'}},
  margin:{l:0,r:0,t:0,b:0},paper_bgcolor:'#111217',plot_bgcolor:'#181b1f',font:{color:'#ccccdc'}};

function seriesKey(p){ return p.kind==='query' ? 'query: '+p.type : 'doc: '+p.collection; }
function seriesColor(p){ return p.kind==='query' ? (TYPE[p.type]||'#000') : (COLL[p.collection]||'#bab0ac'); }

let data, layout, pos={}; // pos: label -> {x,y} in plot coords (for annotation)

if(mode==='3d'){
  sub.textContent='3D — PC1 × PC2 × PC3  ·  orbit + zoom';
  const a=deg*Math.PI/180, t=0.42;
  let R=0; for(const p of P3){const d=Math.hypot(p.x,p.y,p.z); if(d>R)R=d;}
  const pts=P3.map(p=>{const xr=p.x*Math.cos(a)+p.y*Math.sin(a);
    const depth=-p.x*Math.sin(a)+p.y*Math.cos(a);
    const yr=p.z*Math.cos(t)-depth*Math.sin(t);
    return {p, X:xr, Y:yr, depth};});
  let dmin=Infinity,dmax=-Infinity; for(const o of pts){if(o.depth<dmin)dmin=o.depth;if(o.depth>dmax)dmax=o.depth;}
  for(const o of pts) pos[o.p.label]={x:o.X,y:o.Y};
  const groups={};
  for(const o of pts){ const k=seriesKey(o.p); (groups[k]??=[]).push(o); }
  data=Object.entries(groups).map(([name,os])=>{
    const isq=name.startsWith('query'); const base=isq?11:5;
    return {type:'scatter',mode:'markers',name,
      x:os.map(o=>o.X), y:os.map(o=>o.Y),
      marker:{ color:seriesColor(os[0].p),
        size:os.map(o=>{const n=(o.depth-dmin)/((dmax-dmin)||1); return base*(0.55+0.9*n);}),
        symbol:isq?os.map(o=>o.p.hit===false?'circle-open':'diamond'):'circle',
        opacity:isq?1:0.6,
        line:isq?{width:1.5,color:'#e6e6e6'}:undefined }};
  });
  const rng=R*1.05/Math.max(zoom,0.001);
  const ax={range:[-rng,rng],visible:false,zeroline:false};
  layout={...common, xaxis:ax, yaxis:{...ax,scaleanchor:'x',scaleratio:1}};
} else {
  sub.textContent='2D — PC1 × PC2  ·  docs by collection · queries by type (open = retrieval miss)';
  const groups={}; for(const p of P2){const k=seriesKey(p); (groups[k]??=[]).push(p);}
  for(const p of P2) pos[p.label]={x:p.x,y:p.y};
  data=Object.entries(groups).map(([name,ps])=>{
    const isq=name.startsWith('query');
    return {type:'scatter',mode:'markers',name,
      x:ps.map(p=>p.x), y:ps.map(p=>p.y),
      marker:{ color:seriesColor(ps[0]), size:isq?11:5, opacity:isq?1:0.6,
        symbol:isq?ps.map(p=>p.hit===false?'circle-open':'diamond'):'circle',
        line:isq?{width:1.5,color:'#e6e6e6'}:undefined }};
  });
  const g={zeroline:false,gridcolor:'#2a2d33',color:'#ccccdc',linecolor:'#2a2d33'};
  layout={...common, xaxis:{title:'PC1',...g}, yaxis:{title:'PC2',...g}};
}

// Click-style callout on a named point.
if(label && pos[label]){
  const short=label.split('/').pop();
  const px=pos[label].x, py=pos[label].y;            // offset the box toward center so it never clips
  const ax = px>=0 ? -54 : 54, ay = py>=0 ? 46 : -46;
  layout.annotations=[{x:px,y:py,text:short,showarrow:true,
    arrowhead:3,arrowsize:1.2,arrowwidth:1.5,arrowcolor:'#ccccdc',ax,ay,
    font:{color:'#ffffff',size:13},bgcolor:'rgba(31,35,41,0.92)',bordercolor:'#ccccdc',borderwidth:1,borderpad:4}];
}

Plotly.newPlot('p',data,layout,{staticPlot:true,responsive:false}).then(()=>{document.body.setAttribute('data-ready','1');});
</script></body></html>`;

writeFileSync(resolve(DIR, "render-frame.html"), html);

// ---- storyboard ------------------------------------------------------------
const plan = [];
plan.push({ mode: "2d", deg: 0, zoom: 1, label: "", delay: 150 });           // 2D establish
plan.push({ mode: "2d", deg: 0, zoom: 1, label: "openclaw-memory-dir/2026-06-09.md", delay: 110 }); // 2D click
const N = 48;
for (let i = 0; i < N; i++) {
  const deg = +(i * (360 / N)).toFixed(2);
  const phase = i / N;
  const zoom = +(1 + 0.6 * Math.sin(Math.PI * phase)).toFixed(3);             // 1 -> ~1.6 -> 1
  let label = "";
  if (i >= 8 && i < 14) label = "claude-memory-dir/infra/claude-qmd-memory.md";
  else if (i >= 20 && i < 26) label = "openclaw-memory-dir/2026-06-09.md";
  else if (i >= 32 && i < 38) label = "cross-whatsapp";
  plan.push({ mode: "3d", deg, zoom, label, delay: 7 });
}
writeFileSync(resolve(DIR, "frameplan.json"), JSON.stringify(plan, null, 0));
console.log(`Wrote render-frame.html + frameplan.json (${plan.length} frames; ${P3.length} points)`);
