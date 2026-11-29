/**
 * Canonical network names for the agent/demo stack.
 *
 * User-facing flags and docs say `localnet | preprod | mainnet`; the Midnight
 * SDK calls the local docker devnet `undeployed`. This module owns that
 * mapping so every consumer (CLI flags, agents, scripts) agrees.
 * @module
 */

export type AgentNetwork = 'localnet' | 'preprod' | 'mainnet';

const NETWORKS: readonly AgentNetwork[] = ['localnet', 'preprod', 'mainnet'];

/**
 * Normalize a raw network token to our canonical name. Accepts the SDK's
 * 'undeployed' as an alias for 'localnet'. Throws on anything else.
 */
export function normalizeNetwork(raw: string | undefined): AgentNetwork {
  const id = (raw ?? 'localnet').trim().toLowerCase();
  if (id === 'undeployed' || id === 'localnet') return 'localnet';
  if (NETWORKS.includes(id as AgentNetwork)) return id as AgentNetwork;
  throw new Error(`unknown network "${raw}" — use localnet | preprod | mainnet`);
}

/** Canonical name → the network id the Midnight SDK/providers expect. */
export function sdkNetworkId(network: AgentNetwork): string {
  return network === 'localnet' ? 'undeployed' : network;
}

/**
 * Resolve the network from an explicit flag, then `AMM_NETWORK`, then
 * `AMM_NETWORK_ID`, defaulting to localnet.
 */
export function resolveNetwork(flag?: string): AgentNetwork {
  return normalizeNetwork(flag ?? process.env.AMM_NETWORK ?? process.env.AMM_NETWORK_ID ?? 'localnet');
}
