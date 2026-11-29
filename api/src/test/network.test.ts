import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizeNetwork, resolveNetwork, sdkNetworkId } from '../amm/network.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('normalizeNetwork', () => {
  it('accepts the canonical names and the localnet alias', () => {
    expect(normalizeNetwork('localnet')).toBe('localnet');
    expect(normalizeNetwork('preprod')).toBe('preprod');
    expect(normalizeNetwork('mainnet')).toBe('mainnet');
    // The SDK's name for localnet is undeployed — accept it as input.
    expect(normalizeNetwork('undeployed')).toBe('localnet');
  });

  it('throws on unknown names', () => {
    expect(() => normalizeNetwork('testnet')).toThrow(/unknown network/);
    expect(() => normalizeNetwork('')).toThrow(/unknown network/);
  });
});

describe('sdkNetworkId', () => {
  it('maps localnet to the SDK id and passes the rest through', () => {
    expect(sdkNetworkId('localnet')).toBe('undeployed');
    expect(sdkNetworkId('preprod')).toBe('preprod');
    expect(sdkNetworkId('mainnet')).toBe('mainnet');
  });
});

describe('resolveNetwork', () => {
  it('prefers an explicit flag over the env', () => {
    vi.stubEnv('AMM_NETWORK', 'localnet');
    vi.stubEnv('AMM_NETWORK_ID', 'localnet');
    expect(resolveNetwork('preprod')).toBe('preprod');
  });

  it('falls back to AMM_NETWORK, then AMM_NETWORK_ID, then localnet', () => {
    vi.stubEnv('AMM_NETWORK', 'preprod');
    vi.stubEnv('AMM_NETWORK_ID', 'localnet');
    expect(resolveNetwork()).toBe('preprod');
    delete process.env.AMM_NETWORK;
    expect(resolveNetwork()).toBe('localnet');
    delete process.env.AMM_NETWORK_ID;
    expect(resolveNetwork()).toBe('localnet');
  });
});
