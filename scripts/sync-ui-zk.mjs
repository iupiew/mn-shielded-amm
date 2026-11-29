/**
 * Refresh ui/public/contract/compiled/pool from contract/managed/pool.
 *
 * The browser fetches prover/verifier/zkir artifacts from
 * `${origin}/contract/compiled/pool` (FetchZkConfigProvider, see
 * api/src/amm/browser.ts DEFAULT_ZK_BASE_PATH) — a stale copy there makes
 * in-browser proofs fail against the deployed contract. Wired as
 * ui predev/prebuild so it cannot drift; run manually with:
 *
 *   node scripts/sync-ui-zk.mjs
 *
 * keys/*.prover (~195 MiB) are deliberately NOT copied: Cloudflare Workers
 * assets cap files at 25 MiB, and the proving keys dwarf everything else.
 * Dev still serves them on-demand from contract/managed via the zk-keys
 * dev-server middleware in ui/vite.config.ts; a deployed UI needs its
 * zkBaseUri pointed at a host that serves the keys (see README).
 */
import { cpSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const src = join(root, 'contract', 'managed', 'pool');
const dest = join(root, 'ui', 'public', 'contract', 'compiled', 'pool');

if (!existsSync(join(src, 'keys', 'faucet.verifier'))) {
  console.error(`sync-ui-zk: missing managed artifacts at ${src} (run the contract build first)`);
  process.exit(1);
}
rmSync(dest, { recursive: true, force: true });
cpSync(src, dest, {
  recursive: true,
  filter: (p) => !p.endsWith('.prover'),
});
console.log(`sync-ui-zk: ${src} → ${dest} (keys/*.prover excluded, dev-middleware only)`);

// Token registry → ui/public/tokens.json (swap/balances/chart fetch /tokens.json).
// Optional: a missing registry just means A/B fallback labels in the UI.
const tokensSrc = join(root, 'tokens.json');
const tokensDest = join(root, 'ui', 'public', 'tokens.json');
if (existsSync(tokensSrc)) {
  cpSync(tokensSrc, tokensDest);
  console.log(`sync-ui-zk: ${tokensSrc} → ${tokensDest}`);
} else {
  console.log(`sync-ui-zk: no ${tokensSrc} — skipping token registry sync`);
}


// Pool registry → ui/public/pools.json (the Pools tab fetches /pools.json).
// Optional: a missing registry just means an empty pool list in the UI.
const poolsSrc = join(root, 'pools.json');
const poolsDest = join(root, 'ui', 'public', 'pools.json');
if (existsSync(poolsSrc)) {
  cpSync(poolsSrc, poolsDest);
  console.log(`sync-ui-zk: ${poolsSrc} → ${poolsDest}`);
} else {
  console.log(`sync-ui-zk: no ${poolsSrc} — skipping pool registry sync`);
}
