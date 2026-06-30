#!/usr/bin/env bash
# claude-recall.sh — fail-open qmd memory recall for Claude Code.
# Installed to $PREFIX (default ~/.claude/qmd). The installer rewrites the @@VARS@@ below.
#
# Usage: claude-recall.sh [-m fast|deep|query] [-n N] [-c collection] [-s minscore] "<query>"
#   fast  (default): normalized BM25 search, no LLM, timeout 6s   — for the UserPromptSubmit hook
#   deep           : vector-only (vec: + --no-rerank, NO expansion), timeout 30s — on-demand
#   query          : full hybrid (auto-expansion + rerank), timeout 200s — explicit deep dives only
# Always exits 0. Emits a compact <memory-recall> block on stdout, or nothing.
#
# Why these choices (CPU-only safe; see docs/OPTIMIZATIONS.md):
#   - BM25 'search' loads no model (~0.4s) but is literal: raw NL questions return nothing under FTS5
#     AND-semantics, and noise tokens score ~0. So fast mode NORMALIZES (strip punctuation+stopwords)
#     and applies a min-score floor.
#   - 'vsearch' bakes in the 1.7B expansion model (~60s CPU). A structured 'vec:'-only query with
#     --no-rerank skips expansion+rerank → pure embedding + vector search (~5s). That is deep.

set -u

export XDG_CACHE_HOME="@@PREFIX@@/xdg-cache"
export XDG_CONFIG_HOME="@@PREFIX@@/xdg-config"
export QMD_EMBED_MODEL="@@QMD_EMBED_MODEL@@"
@@FORCE_CPU_LINE@@
@@VK_ICD_LINE@@

QMD="@@QMD_BIN@@"
MODE=fast
N=""
COLL=""
MINSCORE=""

while [ $# -gt 0 ]; do
  case "$1" in
    -m) MODE="${2:-fast}"; shift 2 ;;
    -n) N="${2:-}"; shift 2 ;;
    -c) COLL="${2:-}"; shift 2 ;;
    -s) MINSCORE="${2:-}"; shift 2 ;;
    --) shift; break ;;
    -*) shift ;;            # ignore unknown flags, fail-open
    *) break ;;
  esac
done

QUERY="${*:-}"
QUERY="$(printf '%s' "$QUERY" | tr '\n' ' ' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
[ -z "$QUERY" ] && exit 0
[ "${#QUERY}" -lt 3 ] && exit 0

# Strip stopwords + punctuation for the literal BM25 path (fast mode only).
normalize() {
  printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9 ' ' ' | tr ' ' '\n' \
    | grep -Evx 'the|is|a|an|of|to|in|on|for|and|or|how|what|why|when|where|who|do|does|did|can|could|would|should|i|you|it|this|that|with|are|was|be|my|me|we|us|your|please|tell|show|about|get|whats|its|so|if|but|as|at|by|from|have|has|had|will|just|im|ive' 2>/dev/null \
    | tr '\n' ' ' | sed -e 's/  */ /g' -e 's/^ //' -e 's/ $//'
}

# GPU-aware deep: if a GPU flag is present, deep uses full hybrid (better recall, cheap on GPU);
# otherwise vec-only --no-rerank (≈5s on CPU, never the 110s CPU-hybrid cost).
GPU_FLAG="@@PREFIX@@/.gpu"

case "$MODE" in
  deep)
    if [ -f "$GPU_FLAG" ]; then
      TIMEOUT=60; DEFN=6; [ -z "$MINSCORE" ] && MINSCORE=0
      CMD=(query "$QUERY" --format json)
    else
      TIMEOUT=30; DEFN=6; [ -z "$MINSCORE" ] && MINSCORE=0.15
      CMD=(query "vec: $QUERY" --no-rerank --format json)
    fi ;;
  query)
    TIMEOUT=200; DEFN=6; [ -z "$MINSCORE" ] && MINSCORE=0
    CMD=(query "$QUERY" --format json) ;;
  fast|*)
    TIMEOUT=6; DEFN=3; [ -z "$MINSCORE" ] && MINSCORE=0.1
    NQ="$(normalize "$QUERY")"
    [ -z "$NQ" ] && exit 0
    CMD=(search "$NQ" --format json) ;;
esac
[ -z "$N" ] && N="$DEFN"
CMD=("${CMD[0]}" "${CMD[1]}" -n "$N" "${CMD[@]:2}")
[ -n "$COLL" ] && CMD+=(-c "$COLL")

JSON="$(timeout -k 2 "$TIMEOUT" "$QMD" "${CMD[@]}" 2>/dev/null)" || exit 0
[ -z "$JSON" ] && exit 0

printf '%s' "$JSON" | MINSCORE="$MINSCORE" node -e '
let raw=""; const MIN=parseFloat(process.env.MINSCORE||"0")||0;
process.stdin.on("data",d=>raw+=d); process.stdin.on("end",()=>{
  let arr; try { arr = JSON.parse(raw); } catch(e){ process.exit(0); }
  if(!Array.isArray(arr)||arr.length===0) process.exit(0);
  const clip=(s,n)=>{ s=String(s||"").replace(/\s+/g," ").trim(); return s.length>n?s.slice(0,n)+"…":s; };
  let out=[], budget=1800;
  for(const r of arr){
    if(typeof r.score==="number" && r.score<MIN) continue;
    const title=clip(r.title||r.file||"untitled",80);
    const file=String(r.file||"");
    const snip=clip(r.snippet||"",260);
    const block=`- ${title} [${file}]\n  ${snip}`;
    if(budget-block.length<0) break;
    budget-=block.length; out.push(block);
  }
  if(out.length===0) process.exit(0);
  process.stdout.write("<memory-recall source=\"qmd\">\n");
  process.stdout.write("Possibly-relevant prior memory (retrieved, may be stale — verify before relying):\n");
  process.stdout.write(out.join("\n")+"\n");
  process.stdout.write("Read full files with: qmd get <qmd-uri>  (or use claude-recall.sh -m deep \"...\").\n");
  process.stdout.write("</memory-recall>\n");
});
' 2>/dev/null || exit 0
exit 0
