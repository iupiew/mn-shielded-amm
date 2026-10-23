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

export const NETWORK_ID = 'preprod';

/**
 * Blockfrost token for the post-decommission preprod indexer (old
 * indexer.preprod.midnight.network died 2026-10-09). Kept in the gitignored
 * `.env` as `VITE_MN_BLOCKFROST_PROJECT_ID` so vite inlines it locally.
 */
export const BLOCKFROST_PROJECT_ID =
  (import.meta.env.VITE_MN_BLOCKFROST_PROJECT_ID as string | undefined) || undefined;

/**
 * Proof server for in-browser proving. Unset → whatever the wallet's
 * getConfiguration() reports, else the hosted ProofStation. Point at the
 * local proof server (http://127.0.0.1:6300 — CORS-open) to dodge the
 * hosted gateway's 524 timeouts on the big faucet/swap proving keys.
 */
export const PROVER_URI = (import.meta.env.VITE_MN_PROVER_URI as string | undefined) || undefined;

/**
 * Base URL for zk artifacts (verifier/zkir + keys/*.prover). Defaults to
 * same-origin `/contract/compiled/pool`. A Workers-hosted deployment must
 * point this elsewhere: prover keys exceed the Workers 25 MiB-per-asset cap
 * and are not part of the deployed bundle (scripts/sync-ui-zk.mjs).
 */
export const ZK_BASE_URI = (import.meta.env.VITE_MN_ZK_BASE as string | undefined) || undefined;
