import { createReadStream, existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import wasm from 'vite-plugin-wasm';
import topLevelAwait from 'vite-plugin-top-level-await';

/**
 * Dev-only: serve the shared JSONL history written by PriceSampler/TradeJournal
 * (repo-root `history/`) at `/history/<file>.jsonl`, so the Chart tab can poll
 * it without a backend. Prod builds don't include this — the demo runs dev.
 */
function historyDevServer(repoRoot: string): Plugin {
  const allowed = new Set(['pool.jsonl', 'trades.jsonl']);
  return {
    name: 'amm-history-dev-server',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/history', (req, res) => {
        const name = (req.url ?? '').split('?')[0]?.replace(/^\//, '') ?? '';
        if (!allowed.has(name)) {
          res.statusCode = 404;
          res.end();
          return;
        }
        void readFile(join(repoRoot, 'history', name), 'utf8').then(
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

/**
 * Dev-only: serve keys/*.prover (~195 MiB, too big for Workers assets)
 * straight from contract/managed on demand. Prod builds don't include them —
 * see scripts/sync-ui-zk.mjs.
 */
function zkKeysDevServer(repoRoot: string): Plugin {
  const keysDir = join(repoRoot, 'contract', 'managed', 'pool', 'keys');
  const circuits = new Set([
    'addLiquidity', 'faucet', 'pause', 'removeLiquidity', 'seed', 'swap', 'unpause',
  ]);
  return {
    name: 'amm-zk-keys-dev-server',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/contract/compiled/pool/keys', (req, res) => {
        const name = (req.url ?? '').split('?')[0]?.replace(/^\//, '') ?? '';
        const ok = name.endsWith('.prover') && circuits.has(name.slice(0, -'.prover'.length));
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
    historyDevServer(new URL('..', import.meta.url).pathname),
    zkKeysDevServer(new URL('..', import.meta.url).pathname),
    topLevelAwait({
      promiseExportName: '__tla',
      promiseImportName: (i) => `__tla_${i}`,
    }),
    {
      name: 'wasm-module-resolver',
      resolveId(source, importer) {
        if (
          source === '@midnight-ntwrk/onchain-runtime-v3' &&
          importer &&
          importer.includes('@midnight-ntwrk/compact-runtime')
        ) {
          return { id: source, external: false, moduleSideEffects: true };
        }
        return null;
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
