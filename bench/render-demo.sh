#!/usr/bin/env bash
# Render every storyboard frame from frameplan.json headlessly, then assemble the
# dark-theme demo GIF with per-frame delays. Regenerate vendor/plotly.min.js first if
# missing: curl -fsSL -o vendor/plotly.min.js https://cdn.plot.ly/plotly-2.35.2.min.js
set -euo pipefail
cd "$(dirname "$0")"

mkdir -p frames vendor
# Vendor Plotly locally (not committed) so headless rendering needs no network at run time.
[ -f vendor/plotly.min.js ] || curl -fsSL -o vendor/plotly.min.js https://cdn.plot.ly/plotly-2.35.2.min.js

node make-demo.mjs
rm -f frames/seq_*.png

FLAGS="--headless=new --no-sandbox --disable-gpu --hide-scrollbars --force-device-scale-factor=1 --window-size=1000,660 --virtual-time-budget=3500"

# Emit "idx<TAB>delay<TAB>url" lines from the plan, render each frame.
node -e '
const p=require("./frameplan.json");
p.forEach((f,i)=>{
  const u=new URLSearchParams({mode:f.mode,deg:f.deg,zoom:f.zoom,label:f.label});
  console.log(`${String(i).padStart(3,"0")}\t${f.delay}\tfile://'"$PWD"'/render-frame.html?${u.toString()}`);
});' > frames/plan.tsv

while IFS=$'\t' read -r idx delay url; do
  chromium $FLAGS --screenshot="frames/seq_${idx}.png" "$url" 2>/dev/null
done < frames/plan.tsv
echo "rendered $(ls frames/seq_*.png | wc -l) frames"

# Assemble with per-frame delays (ImageMagick), scale + optimize.
args=()
while IFS=$'\t' read -r idx delay url; do
  args+=( -delay "$delay" "frames/seq_${idx}.png" )
done < frames/plan.tsv
magick -loop 0 "${args[@]}" -resize 820x -layers Optimize vector-space-demo.gif
echo "wrote vector-space-demo.gif ($(du -h vector-space-demo.gif | cut -f1))"
