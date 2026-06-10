#!/usr/bin/env bash
# UserPromptSubmit hook: inject fast BM25 memory recall for the submitted prompt.
# Reads the hook payload JSON on stdin; extracts .prompt; calls claude-recall in fast mode.
# Whatever this prints to stdout is injected as additionalContext. ALWAYS exits 0 (non-blocking).
set -u
PROMPT="$(node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{try{process.stdout.write(String(JSON.parse(s).prompt||""))}catch(e){}})' 2>/dev/null)"
[ -z "$PROMPT" ] && exit 0
"@@PREFIX@@/claude-recall.sh" -m fast -n 3 "$PROMPT" 2>/dev/null
exit 0
