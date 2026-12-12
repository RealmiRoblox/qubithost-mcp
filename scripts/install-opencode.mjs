#!/usr/bin/env node
// Installs the QubitHost MCP server into every OpenCode config under ~.
// Backs up each config, merges mcp.qubithost, logs only paths and actions.
//
// Usage:
//   QUBITHOST_API_KEY=qh_... node scripts/install-opencode.mjs
//   QUBITHOST_API_KEY_FILE=~/.qubithost/api_key node scripts/install-opencode.mjs
import { copyFile, readFile, writeFile, chmod, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import path from 'node:path';

const HOME = homedir();
const KEY_DST = path.join(HOME, '.qubithost', 'api_key');
const NODE_BIN = process.execPath;
const SERVER = path.join(import.meta.dirname, '..', 'src', 'server.mjs');

let key = process.env.QUBITHOST_API_KEY?.trim();
if (!key) {
  const src = process.env.QUBITHOST_API_KEY_FILE || KEY_DST;
  key = (await readFile(src, 'utf8')).trim();
}
await mkdir(path.join(HOME, '.qubithost'), { recursive: true });
await writeFile(KEY_DST, key + '\n', { mode: 0o600 });
await chmod(KEY_DST, 0o600);
console.log('key file written:', KEY_DST);

function stripJsonc(text) {
  let out = '';
  let inString = false;
  let quote = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (ch === '\\') { out += next; i += 2; continue; }
      if (ch === quote) inString = false;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") { inString = true; quote = ch; out += ch; i++; continue; }
    if (ch === '/' && next === '/') { while (i < text.length && text[i] !== '\n') i++; continue; }
    if (ch === '/' && next === '*') { i += 2; while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++; i += 2; continue; }
    out += ch;
    i++;
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

const files = execFileSync(
  'bash',
  ['-lc', `find "${HOME}" -maxdepth 5 \\( -name 'opencode.json' -o -name 'opencode.jsonc' \\) -not -path '*/node_modules/*' 2>/dev/null | sort`],
  { encoding: 'utf8' },
)
  .split('\n')
  .map((s) => s.trim())
  .filter(Boolean);

const entry = {
  type: 'local',
  command: [NODE_BIN, SERVER],
  environment: { QUBITHOST_API_KEY_FILE: KEY_DST },
};

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);

for (const file of files) {
  let text;
  try { text = await readFile(file, 'utf8'); } catch { continue; }
  let config;
  try {
    config = JSON.parse(text);
  } catch {
    try { config = JSON.parse(stripJsonc(text)); } catch (e) {
      console.log('SKIP (unparsable):', file, '-', e.message);
      continue;
    }
  }
  if (typeof config !== 'object' || config === null) { console.log('SKIP (not object):', file); continue; }
  config.mcp = config.mcp || {};
  const existing = config.mcp.qubithost;
  if (existing && JSON.stringify(existing.command) === JSON.stringify(entry.command)) {
    console.log('ALREADY:', file);
    continue;
  }
  await copyFile(file, `${file}.bak-qubithost-${stamp}`);
  config.mcp.qubithost = entry;
  await writeFile(file, JSON.stringify(config, null, 2) + '\n');
  console.log(existing ? 'UPDATED:' : 'ADDED:', file);
}
console.log('DONE');
