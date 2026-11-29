/**
 * Preprod deployment configuration for the UI.
 *
 * The address is hardcoded from `.spike/preprod-deploy.json` (that directory
 * is gitignored, so it cannot be a build-time import); override with
 * VITE_MN_CONTRACT_ADDRESS when re-deploying.
 */

/** Deployed pool contract on preprod (scripts/preprod-deploy.mjs → .spike/preprod-deploy.json). */
export const CONTRACT_ADDRESS =
  (import.meta.env.VITE_MN_CONTRACT_ADDRESS as string | undefined) ||
  '763da12c33dd0e770ecc53c1bad8ac4be4f0ff26bba51050697b73ec7a2a8089';

/**
 * Network selection via env or the header switcher's localStorage override
 * (`mn.network`, written pickNetwork()-side — the setting sticks through
 * reloads). Priority: localStorage > VITE_MN_NETWORK > 'preprod'
 * (default connects to the deployed preprod pool; 'undeployed' targets a
 * local `mn localnet up` node — demo:agents:ui sets this).
 * VITE_MN_NETWORK=localnet is accepted as a readable alias for 'undeployed'.
 */
const STORED_NETWORK_KEY = 'mn.network';

/** The stored override, if any (browser only). */
export function storedNetworkId(): string | undefined {
  try {
    const stored = localStorage.getItem(STORED_NETWORK_KEY);
    return stored ? stored : undefined;
  } catch {
    return undefined;
  }
}

interface NetworkOptionDraft {
  readonly id: string;
  readonly label: string;
  readonly enabled: boolean;
}

/** Connect-screen picker options. Mainnet is listed but disabled (dApp is preprod/localnet only). */
const DEFAULT_NETWORK_OPTIONS: readonly NetworkOptionDraft[] = [
  { id: 'mainnet', label: 'mainnet', enabled: false },
  { id: 'preprod', label: 'preprod', enabled: true },
  { id: 'undeployed', label: 'localnet', enabled: true },
];

const envNetwork = (import.meta.env.VITE_MN_NETWORK as string | undefined) || undefined;
const initialNetworkId = storedNetworkId() ?? envNetwork ?? 'preprod';
export const NETWORK_ID = initialNetworkId === 'localnet' ? 'undeployed' : initialNetworkId;

/** Persist a network pick (localStorage) and re-init the whole app via page reload. */
export function pickNetwork(id: string): void {
  try {
    if (id === 'preprod' && !envNetwork) {
      // No env default to shadow — clear the override entirely (default = preprod).
      localStorage.removeItem(STORED_NETWORK_KEY);
    } else {
      localStorage.setItem(STORED_NETWORK_KEY, id);
    }
  } catch {
    // Private-mode localStorage may refuse — switching becomes a harmless no-op.
  }
  window.location.reload();
}

/** User-facing network label for chips/badges ('undeployed' shows as 'localnet'). */
export const NETWORK_LABEL = NETWORK_ID === 'undeployed' ? 'localnet' : NETWORK_ID;

export interface NetworkOption {
  readonly id: string;
  readonly label: string;
  readonly enabled: boolean;
}

export const NETWORK_OPTIONS: readonly NetworkOption[] = DEFAULT_NETWORK_OPTIONS;

/** Normalize a wallet-reported network id ('localnet', 'Preprod', …) to our ids. */
export function normalizeNetworkId(raw: string): string {
  const id = raw.trim().toLowerCase();
  if (id === 'localnet') return 'undeployed';
  return id;
}

/** User-facing label for a normalized network id. */
export function networkLabel(id: string): string {
  return id === 'undeployed' ? 'localnet' : id;
}

/**
 * Explicit indexer endpoints for the browser connect path. On localnet the
 * wallet's getConfiguration() still points at its preprod defaults, so the
 * local node's indexer (http://127.0.0.1:8088/api/v4/graphql + /ws) is passed
 * through explicitly and skips the decommissioned-host rewrite. Unset on
 * preprod → wallet config (Blockfrost rewrite handled in browser.ts).
 */
export const INDEXER_URI =
  (import.meta.env.VITE_MN_INDEXER_URI as string | undefined) ||
  (NETWORK_ID === 'undeployed' ? 'http://127.0.0.1:8088/api/v4/graphql' : undefined);
export const INDEXER_WS_URI =
  (import.meta.env.VITE_MN_INDEXER_WS_URI as string | undefined) ||
  (NETWORK_ID === 'undeployed' ? 'ws://127.0.0.1:8088/api/v4/graphql/ws' : undefined);

/**
 * Blockfrost token for the post-decommission preprod indexer (old
 * indexer.preprod.midnight.network died 2026-10-09). Kept in the gitignored
 * `.env` as `VITE_MN_BLOCKFROST_PROJECT_ID` so vite inlines it locally.
 */
export const BLOCKFROST_PROJECT_ID =
  (import.meta.env.VITE_MN_BLOCKFROST_PROJECT_ID as string | undefined) || undefined;

/**
 * Proof server for in-browser proving. Unset on preprod → whatever the
 * wallet's getConfiguration() reports, else the hosted ProofStation. On
 * localnet defaults to the local proof server (http://127.0.0.1:6300 —
 * CORS-open), which dodges both hosted 524 timeouts and the hosted
 * prover's refusal to serve the dev chain's proving keys.
 */
export const PROVER_URI =
  (import.meta.env.VITE_MN_PROVER_URI as string | undefined) ||
  (NETWORK_ID === 'undeployed' ? 'http://127.0.0.1:6300' : undefined);

/**
 * Base URL for zk artifacts (verifier/zkir + keys/*.prover). Defaults to
 * same-origin `/contract/compiled/pool`. A Workers-hosted deployment must
 * point this elsewhere: prover keys exceed the Workers 25 MiB-per-asset cap
 * and are not part of the deployed bundle (scripts/sync-ui-zk.mjs).
 */
export const ZK_BASE_URI = (import.meta.env.VITE_MN_ZK_BASE as string | undefined) || undefined;

/**
 * History feed host: dev → the vite middleware (same origin, no prefix);
 * deployed dashboard → the data Worker (`VITE_MN_HISTORY_BASE`, served by
 * data-worker/worker.mjs and refreshed by scripts/sync-dashboard.mjs).
 * Paths below it mirror the journal tree exactly: `pool.jsonl`,
 * `agents/live.json`, `run-meta.json`, …
 */
export const HISTORY_BASE = (import.meta.env.VITE_MN_HISTORY_BASE as string | undefined) || '';

/** Build a /history/… URL against the active feed host. */
export function historyUrl(path: string): string {
  const suffix = path.startsWith('history/') ? path.slice('history/'.length) : path;
  return `${HISTORY_BASE}/history/${suffix.replace(/^\//, '')}`;
}
