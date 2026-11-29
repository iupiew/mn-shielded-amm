/**
 * Data Worker for the public dashboard (deployed behind `scripts/sync-dashboard.mjs`).
 *
 * Production UI (the static `ui/wrangler.jsonc` Worker) points
 * `VITE_MN_HISTORY_BASE` at this origin and fetches the exact same
 * `/history/…` paths the vite dev middleware serves — so the app cannot tell
 * live-backend vs dashboard apart.
 *
 * Storage: one KV namespace, one key per history file (e.g. `agents/live.json`).
 * Values are the raw JSONL/JSON files; `sync-dashboard.mjs` keeps them fresh.
 */

const HISTORY_PREFIX = 'history/';
const MAX_BYTES = 12 * 1024 * 1024; // KV values are ≤ 25 MiB; cap reads conservatively

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // CORS: the served dashboard may live on another origin than the data
    // Worker, so all reads must be openly readable (write access lives in
    // wrangler auth, not in code).
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, OPTIONS',
      'access-control-allow-headers': 'content-type',
    };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('method not allowed', { status: 405, headers: cors });
    }

    if (url.pathname === '/health' || url.pathname === '/') {
      return new Response(JSON.stringify({ ok: true, service: 'mn-amm-history', prefix: HISTORY_PREFIX }), {
        headers: { 'content-type': 'application/json', ...cors },
      });
    }

    if (!url.pathname.startsWith(HISTORY_PREFIX)) {
      return new Response('not found', { status: 404, headers: cors });
    }
    const key = decodeURIComponent(url.pathname.slice(HISTORY_PREFIX.length));
    // Path traversal: keys are flat file names (no slashes above dirs) and
    // never contain `..` — reject anything that smells like a traversal.
    if (!key || key.includes('..') || key.startsWith('/') || key.endsWith('/')) {
      return new Response('bad key', { status: 400, headers: cors });
    }

    let value;
    try {
      value = await env.HISTORY.get(key, { cacheTtl: 5 });
    } catch (error) {
      return new Response(JSON.stringify({ ok: false, error: String(error) }), {
        status: 502,
        headers: { 'content-type': 'application/json', ...cors },
      });
    }
    if (value === null) return new Response('not found', { status: 404, headers: cors });
    if (value.length > MAX_BYTES) return new Response('payload too large', { status: 413, headers: cors });

    const isJsonPath = key.endsWith('.json') || key.endsWith('.jsonl');
    return new Response(value, {
      headers: {
        'content-type': isJsonPath ? 'application/json' : 'text/plain',
        'cache-control': 'public, max-age=3',
        ...cors,
      },
    });
  },
};
