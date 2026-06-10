#!/usr/bin/env node
/* jsonedit.js — jq-free, idempotent JSON edits for the installer.
 * Usage:
 *   node jsonedit.js merge-hooks   <settings.json> <hooks.json>   # merge our hook blocks (idempotent)
 *   node jsonedit.js unmerge-hooks <settings.json> <prefix>       # remove hooks whose command starts with <prefix>
 *   node jsonedit.js add-mcp       <claude.json> <name> <bin> <envJson> <timeoutMs>
 *   node jsonedit.js remove-mcp    <claude.json> <name>
 * Reads file (or starts {} if missing/empty), writes pretty JSON back. Never throws on missing file.
 */
const fs = require("fs");

function load(p) {
  try { const t = fs.readFileSync(p, "utf8").trim(); return t ? JSON.parse(t) : {}; }
  catch (e) { return {}; }
}
function save(p, obj) { fs.writeFileSync(p, JSON.stringify(obj, null, 2) + "\n"); }

const [, , cmd, file, ...rest] = process.argv;
if (!cmd || !file) { console.error("jsonedit: missing args"); process.exit(2); }
const c = load(file);

if (cmd === "merge-hooks") {
  const hooks = JSON.parse(fs.readFileSync(rest[0], "utf8"));
  c.hooks = c.hooks || {};
  for (const ev of Object.keys(hooks)) {
    const incoming = hooks[ev];
    const existing = Array.isArray(c.hooks[ev]) ? c.hooks[ev] : [];
    // Idempotency: drop any existing entry that references one of our commands, then append ours.
    const ourCmds = new Set();
    for (const grp of incoming) for (const h of (grp.hooks || [])) ourCmds.add(h.command);
    const filtered = existing.filter(grp =>
      !(grp.hooks || []).some(h => ourCmds.has(h.command)));
    c.hooks[ev] = filtered.concat(incoming);
  }
  save(file, c);
} else if (cmd === "unmerge-hooks") {
  const prefix = rest[0];
  if (c.hooks) {
    for (const ev of Object.keys(c.hooks)) {
      c.hooks[ev] = (c.hooks[ev] || []).filter(grp =>
        !(grp.hooks || []).some(h => typeof h.command === "string" && h.command.startsWith(prefix)));
      if (c.hooks[ev].length === 0) delete c.hooks[ev];
    }
    if (Object.keys(c.hooks).length === 0) delete c.hooks;
  }
  save(file, c);
} else if (cmd === "add-mcp") {
  const [name, bin, envJson, timeoutMs] = rest;
  c.mcpServers = c.mcpServers || {};
  c.mcpServers[name] = {
    type: "stdio",
    command: bin,
    args: ["mcp"],
    env: JSON.parse(envJson || "{}"),
    timeout: parseInt(timeoutMs || "200000", 10),
  };
  save(file, c);
} else if (cmd === "remove-mcp") {
  const [name] = rest;
  if (c.mcpServers && c.mcpServers[name]) { delete c.mcpServers[name]; save(file, c); }
} else {
  console.error("jsonedit: unknown command " + cmd); process.exit(2);
}
