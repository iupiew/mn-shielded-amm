import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { formatTokenAmount, parseTokenRegistry, tokenLabel } from '../amm/token-core.js';
import { loadTokens, tokenRegistryPath } from '../amm/token-registry.js';

const REPO_TOKENS = fileURLToPath(new URL('../../../tokens.json', import.meta.url));

const NIGHT = '4c1d4a1c9ac4daef747d71d9e76da01acbf2e7f4c9e265b375481bece9c7bcd8';
const MUSD = '3e0f6cbb4e89a6b6d242932c919157a6fb520aa0d8e562abc2631988654f5ad3';

const file = (tokens: unknown): string => JSON.stringify({ tokens });

describe('parseTokenRegistry', () => {
  it('parses the shipped registry shape', () => {
    const tokens = parseTokenRegistry(
      file({
        [NIGHT]: { ticker: 'NIGHT', name: 'NIGHT', decimals: 6 },
        [MUSD.toUpperCase()]: { ticker: 'mUSD', name: 'mUSD', decimals: 6 },
      }),
    );
    expect(tokens[NIGHT]!.ticker).toBe('NIGHT');
    // Color keys are normalized to lowercase.
    expect(tokens[MUSD]!.ticker).toBe('mUSD');
  });

  it('reads missing/blank/invalid content as empty and skips bad entries', () => {
    const tokens = parseTokenRegistry(file({ nope: { ticker: 'X' }, [NIGHT]: { ticker: 'NIGHT', decimals: 1e9 } }));
    expect(Object.keys(tokens)).toEqual([NIGHT]);
    expect(tokens[NIGHT]!.decimals).toBe(6); // clamped
    expect(tokenLabel(tokens, NIGHT, 'A')).toBe('NIGHT');
    expect(tokenLabel(tokens, MUSD, 'B')).toBe('B');
  });

  it('falls back gracefully on garbage', () => {
    expect(parseTokenRegistry(null)).toEqual({});
    expect(parseTokenRegistry('not json{')).toEqual({});
    expect(parseTokenRegistry('{}')).toEqual({});
  });
});

describe('tokenLabel / formatTokenAmount', () => {
  const tokens = parseTokenRegistry(
    file({
      [NIGHT]: { ticker: 'NIGHT', name: 'NIGHT', decimals: 6 },
      [MUSD]: { ticker: 'mUSD', name: 'mUSD stablecoin', decimals: 6 },
    }),
  );

  it('labels known colors and falls back per side', () => {
    expect(tokenLabel(tokens, NIGHT, 'A')).toBe('NIGHT');
    expect(tokenLabel(tokens, MUSD, 'B')).toBe('mUSD');
    expect(tokenLabel({}, NIGHT, 'A')).toBe('A');
    expect(tokenLabel(tokens, null, 'A')).toBe('A');
  });

  it('formats amounts with decimals regardless of raw type', () => {
    expect(formatTokenAmount(tokens, NIGHT, '250000')).toBe('0.25');
    expect(formatTokenAmount(tokens, MUSD, 1234567n)).toBe('1.234567');
    expect(formatTokenAmount(tokens, NIGHT, null)).toBe('0');
    // Unknown color: decimals 0 → raw passthrough.
    expect(formatTokenAmount({}, MUSD, '250000')).toBe('250,000');
  });
});

describe('token registry file', () => {
  it('exposes the repo tokens.json path with AMM_TOKENS_FILE override', () => {
    expect(tokenRegistryPath()).toMatch(/tokens\.json$/);
  });

  it('reads the shipped tokens.json with both pool tokens', () => {
    const tokens = loadTokens(REPO_TOKENS);
    expect(tokens[NIGHT]!.ticker).toBe('NIGHT');
    expect(tokens[MUSD]!.ticker).toBe('mUSD');
    expect(loadTokens('does-not-exist.json')).toEqual({});
  });
});
