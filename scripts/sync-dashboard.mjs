/**
 * Mirror the local journal dir (pool.jsonl, trades.jsonl, agents/*.jsonl,
 * run-meta.json, agents/results.jsonl) into the public dashboard KV.
 *
 * Usage:
 *   node scripts/sync-dashboard.mjs [--dir history/preprod] [--env data-worker]
 *
 * Config (env vars): CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_KV_HISTORY_ID
 * (same ids `data-worker/wrangler.jsonc` deploys with). Requires `wrangler`
 * (ui/workspace devDependency) and CLOUDFLARE_API_TOKEN for non-interactive.
 */

import { readdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync, statSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const MIRROR = [
  'pool.jsonl',
  'trades.jsonl',
  'run-meta.json',
  'agents/live.json',
  'agents/results.jsonl',
];

function parseArgs(argv) {
  return { dir: process.env.AMM_HISTORY_DIR ?? 'history/preprod' };
}
void parseArgs;

function listAgentJournals(dir) {
  const agentsDir = join(dir, 'agents');
  if (!existsSync(agentsDir) || !statSync(agentsDir).isDirectory()) return [];
  return readdirSync(agentsDir).filter((name) => name !== 'results.jsonl' && name.endsWith('.jsonl'));
}

const { dir } = parseArgs(process.argv.slice(2));
const root = resolve(dir);
if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
  console.error(`sync-dashboard: no such dir ${root} (point --dir at an AMM_HISTORY_DIR)`);
  process.exit(1);
}

const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
const kvId = process.env.CLOUDFLARE_KV_HISTORY_ID;
if (!accountId || !kvId) {
  console.error('sync-dashboard: set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_KV_HISTORY_ID (wrangler kv namespace info)');
  process.exit(1);
}

const entries = [];
for (const rel of MIRROR) {
  const path = join(root, rel);
  if (!existsSync(path)) continue;
  entries.push({ key: `history/${rel.replace(/^\//, '')}`, value: readFileSync(path, 'utf8') });
}
for (const name of listAgentJournals(root)) {
  entries.push({ key: `history/agents/${name}`, value: readFileSync(join(root, 'agents', name), 'utf8') });
}
if (!entries.length) {
  console.error(`sync-dashboard: nothing to push (empty journal tree at ${root})`);
  process.exit(1);
}

// wrangler kv bulk put wants an array of {key, value} — stage it in a temp
// file because agent journals can outrun argv limits.
const staging = join(mkdtempSync(join(tmpdir(), 'mn-kv-')), 'bulk.json');
writeFileSync(staging, JSON.stringify(entries));
console.log(`sync-dashboard: ${entries.length} file(s) from ${root} → KV ${kvId.slice(0, 8)}…`);

const wrangler = resolve('ui/node_modules/.bin/wrangler');
const result = spawnSync(
  'node',
  [wrangler, 'kv', 'key', 'bulk', 'put', staging, '--namespace-id', kvId, '--account-id', accountId],
  { stdio: 'inherit' },
);
rmSync(staging, { recursive: true, force: true });
process.exit(result.status ?? 1);
