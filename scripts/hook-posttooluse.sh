#!/usr/bin/env bash
# PostToolUse(Write|Edit) hook: if the edited file is under the memory dir, refresh the index.
# Reads the hook payload JSON on stdin; extracts .tool_input.file_path. ALWAYS exits 0; never blocks.
set -u
MEMDIR="@@MEMORY_DIR@@"
FP="$(node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{try{const j=JSON.parse(s);process.stdout.write(String((j.tool_input&&j.tool_input.file_path)||""))}catch(e){}})' 2>/dev/null)"
case "$FP" in
  "$MEMDIR"/*) "@@PREFIX@@/reindex.sh" >/dev/null 2>&1 & disown ;;
esac
exit 0
