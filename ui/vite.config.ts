import { createReadStream, existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import wasm from 'vite-plugin-wasm';
import topLevelAwait from 'vite-plugin-top-level-await';

/**
 * Dev-only: serve the shared history written by PriceSampler / TradeJournal /
 * the agent runner (repo-root `history/`, or AMM_HISTORY_DIR) under
 * `/history/…`, so the Chart and Agents tabs can poll without a backend.
 * Prod builds don't include this — the demo runs dev.
 *
 * Paths served:
 *   /history/pool.jsonl             pool price samples
 *   /history/trades.jsonl           trade journal (agent + cli)
 *   /history/run-meta.json          latest run config/status
 *   /history/agents/results.json    end-of-run summaries (latest)
 *   /history/agents/results.jsonl   append-only run snapshot history
 *   /history/agents/live.json       running-session registry
 *   /history/agents/<id>.jsonl      one agent's net-worth samples
 */
function historyDevServer(historyRoot: string): Plugin {
  const flat = new Set(['pool.jsonl', 'trades.jsonl', 'run-meta.json']);
  const agentsFlat = new Set(['results.json', 'live.json', 'results.jsonl']);
  const safeId = /^[a-z0-9_-]{1,32}$/;
  return {
    name: 'amm-history-dev-server',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/history', (req, res) => {
        const segments = (req.url ?? '').split('?')[0]?.split('/').filter(Boolean) ?? [];
        let relative: string | null = null;
        if (segments.length === 1 && flat.has(segments[0]!)) {
          relative = segments[0]!;
        } else if (segments.length === 2 && segments[0] === 'agents') {
          const name = segments[1]!;
          const idBase = name.endsWith('.jsonl') ? name.slice(0, -'.jsonl'.length) : '';
          if (agentsFlat.has(name) || (name.endsWith('.jsonl') && safeId.test(idBase))) {
            relative = join('agents', name);
          }
        }
        if (relative === null) {
          res.statusCode = 404;
          res.end();
          return;
        }
        void readFile(join(historyRoot, relative), 'utf8').then(
          (text) => {
            res.setHeader('Content-Type', 'application/x-ndjson');
            res.end(text);
          },
          () => {
            res.statusCode = 404;
            res.end();
          },
        );
      });
    },
  };
}

const root = fileURLToPath(new URL('..', import.meta.url));
const apiRequire = createRequire(join(root, 'api', 'package.json'));

/**
 * Dev-only: serve keys/*.prover (~195 MiB, too big for Workers assets)
 * straight from contract/managed on demand. Prod builds don't include the
 * .prover files (see scripts/sync-ui-zk.mjs) but DO ship the 2 KiB .verifier
 * files, so this middleware mirrors that split: .prover + .verifier both
 * served here.
 */
function zkKeysDevServer(repoRoot: string): Plugin {
  const keysDir = join(repoRoot, 'contract', 'managed', 'pool', 'keys');
  const circuits = new Set([
    'addLiquidity', 'faucet', 'pause', 'removeLiquidity', 'seed', 'swap', 'unpause',
  ]);
  const extensions = ['.prover', '.verifier'] as const;
  return {
    name: 'amm-zk-keys-dev-server',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/contract/compiled/pool/keys', (req, res) => {
        const name = (req.url ?? '').split('?')[0]?.replace(/^\//, '') ?? '';
        const ext = extensions.find((e) => name.endsWith(e));
        const ok = ext !== undefined && circuits.has(name.slice(0, -ext.length));
        if (!ok || !existsSync(join(keysDir, name))) {
          res.statusCode = 404;
          res.end();
          return;
        }
        res.setHeader('Content-Type', 'application/octet-stream');
        createReadStream(join(keysDir, name)).pipe(res);
      });
    },
  };
}

export default defineConfig({
  cacheDir: './.vite',
  // Repo-root .env (same file the CLI's loadRepoEnv walks up to) — supplies
  // VITE_MN_BLOCKFROST_PROJECT_ID and friends to the dashboard.
  envDir: '..',
  build: {
    target: 'esnext',
    minify: false,
    rollupOptions: {
      output: {
        // Function form: matches every .pnpm copy of the wasm runtime
        // (3.0.0 via midnight-js-protocol, 3.1.2 via compact-runtime) —
        // a string entry would have to resolve the package from ui/ itself.
        manualChunks(id: string) {
          if (id.includes('@midnight-ntwrk/onchain-runtime-v3')) return 'wasm';
          return undefined;
        },
      },
    },
    commonjsOptions: {
      transformMixedEsModules: true,
      extensions: ['.js', '.cjs'],
      ignoreDynamicRequires: true,
    },
  },
  plugins: [
    react(),
    tailwindcss(),
    wasm(),
    historyDevServer(
      (() => {
        const configured = process.env.AMM_HISTORY_DIR ?? 'history';
        return configured.startsWith('/') ? configured : join(new URL('..', import.meta.url).pathname, configured);
      })(),
    ),
    zkKeysDevServer(new URL('..', import.meta.url).pathname),
    topLevelAwait({
      promiseExportName: '__tla',
      promiseImportName: (i) => `__tla_${i}`,
    }),
    {
      name: 'wasm-module-resolver',
      resolveId(source, importer) {
        if (source !== '@midnight-ntwrk/onchain-runtime-v3' || !importer) return null;
        // Build path (pre-pnpm behavior): compact-runtime's bare import stays a
        // bare module id so rollup's manualChunks can group it.
        if (importer.includes('@midnight-ntwrk/compact-runtime')) {
          return { id: source, external: false, moduleSideEffects: true };
        }
        // The package's exports map has a `browser`/`node` split: the node
        // condition picks midnight_onchain_runtime_wasm_fs.js (readFileSync),
        // which crashes in the browser. CJS require paths (protocol's
        // onchain-runtime.cjs) resolve with node conditions, so pin every
        // other importer to the *browser* glue sitting next to the copy the
        // importer sees (pnpm nests per-package versions).
        try {
          const entry = createRequire(importer).resolve(source);
          return join(dirname(entry), 'midnight_onchain_runtime_wasm.js');
        } catch {
          // Dev pre-bundled chunks (.vite/deps) have no node_modules context —
          // resolve the runtime from compact-runtime's own nested copy
          // (api/ owns compact-runtime; onchain itself is not a direct api dep).
          try {
            const crEntry = apiRequire.resolve('@midnight-ntwrk/compact-runtime');
            const entry = createRequire(crEntry).resolve(source);
            return join(dirname(entry), 'midnight_onchain_runtime_wasm.js');
          } catch {
            return null;
          }
        }
      },
    },
  ],
  optimizeDeps: {
    esbuildOptions: {
      target: 'esnext',
      supported: { 'top-level-await': true },
      platform: 'browser',
      format: 'esm',
      loader: { '.wasm': 'binary' },
    },
    include: ['@midnight-ntwrk/compact-runtime'],
    exclude: [
      '@midnight-ntwrk/onchain-runtime-v3',
      '@midnight-ntwrk/onchain-runtime-v3/midnight_onchain_runtime_wasm_bg.wasm',
      '@midnight-ntwrk/onchain-runtime-v3/midnight_onchain_runtime_wasm.js',
    ],
  },
  resolve: {
    extensions: ['.mjs', '.js', '.ts', '.tsx', '.json', '.wasm'],
    mainFields: ['browser', 'module', 'main'],
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server: {
    port: 3000,
    open: true,
  },
});
