/**
 * Thin wallet layer for the React UI.
 *
 * Wraps api/src/amm/browser.js (createBrowserAmm) — all AMM logic stays in
 * the api workspace. Network defaults to preprod (Lace/1AM reject
 * undeployed); VITE_MN_NETWORK=undeployed targets a local `mn localnet`
 * node (Nightly supports the dev chain).
 */

import type { ContractAddress } from '@midnight-ntwrk/midnight-js-protocol/compact-runtime';
import type { BrowserAmm as BrowserAmmImpl, WalletInfo as WalletInfoImpl } from 'mn-amm-api/dist/api/src/amm/browser.js';
import {
  BLOCKFROST_PROJECT_ID,
  CONTRACT_ADDRESS,
  INDEXER_URI,
  INDEXER_WS_URI,
  NETWORK_ID as CONFIG_NETWORK_ID,
  NETWORK_LABEL as CONFIG_NETWORK_LABEL,
  NETWORK_OPTIONS as CONFIG_NETWORK_OPTIONS,
  normalizeNetworkId as configNormalizeNetworkId,
  networkLabel as configNetworkLabel,
  PROVER_URI,
  ZK_BASE_URI,
  type NetworkOption,
} from './config';

export type BrowserAmm = BrowserAmmImpl;
export type WalletInfo = WalletInfoImpl;
export type { NetworkOption };

type BrowserAmmModule = typeof import('mn-amm-api/dist/api/src/amm/browser.js');

export const NETWORK_ID = CONFIG_NETWORK_ID;
export const NETWORK_LABEL = CONFIG_NETWORK_LABEL;
export const NETWORK_OPTIONS = CONFIG_NETWORK_OPTIONS;
export const normalizeNetworkId = configNormalizeNetworkId;
export const networkLabel = configNetworkLabel;
export { CONTRACT_ADDRESS };

let modulePromise: Promise<BrowserAmmModule> | undefined;

function loadModule(): Promise<BrowserAmmModule> {
  modulePromise ??= import('mn-amm-api/dist/api/src/amm/browser.js');
  return modulePromise;
}

/** Wallets currently injected under window.midnight. Poll until non-empty before connect. */
export async function getAvailableWallets(): Promise<WalletInfo[]> {
  const mod = await loadModule();
  return mod.listWallets();
}

export async function waitForWallets(timeoutMs = 3000): Promise<WalletInfo[]> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const wallets = await getAvailableWallets();
    if (wallets.length > 0) return wallets;
    if (Date.now() >= deadline) return [];
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Connect the preferred (or given) wallet and wire AmmApi for the deployed pool. */
export async function connectWallet(options?: {
  contractAddress?: ContractAddress;
  walletKey?: string;
  /** Connect hint; defaults to the env-selected network. The wallet may report a different network — see BrowserAmm.walletNetworkId. */
  networkId?: string;
}): Promise<BrowserAmm> {
  const mod = await loadModule();
  return mod.createBrowserAmm({
    contractAddress: (options?.contractAddress ?? CONTRACT_ADDRESS) as ContractAddress,
    networkId: options?.networkId ?? NETWORK_ID,
    walletKey: options?.walletKey,
    proverServerUri: PROVER_URI,
    zkBaseUri: ZK_BASE_URI,
    indexerProjectId: BLOCKFROST_PROJECT_ID,
    indexerUri: INDEXER_URI,
    indexerWsUri: INDEXER_WS_URI,
  });
}

/** Re-export friendly error mapping used by the UI. */
export function friendlyWalletError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
