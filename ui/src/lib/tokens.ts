/** Token registry (`/tokens.json`, copied from the repo root by scripts/sync-ui-zk.mjs). */

import { useEffect, useState } from 'react';
import {
  formatTokenAmount,
  parseTokenRegistry,
  tokenLabel,
  type ColorHex,
  type TokenMeta,
} from 'mn-amm-api/dist/api/src/amm/token-core.js';

export type { ColorHex, TokenMeta };

/** color-hex → token metadata, tolerant of missing file. */
export type TokenMap = Record<ColorHex, TokenMeta>;

let cache: TokenMap | null = null;

/** Fetch (and memoize) the token registry; a missing file still resolves — to an empty map. */
export async function fetchTokenRegistry(): Promise<TokenMap> {
  if (cache) return cache;
  const response = await fetch('/tokens.json', { cache: 'no-store' });
  if (!response.ok) throw new Error(`tokens.json unavailable (HTTP ${response.status})`);
  cache = parseTokenRegistry(await response.text());
  return cache;
}

/** React hook: the token registry, ready once fetched (missing file ⇒ ready with empty map). */
export function useTokens(): { tokens: TokenMap; ready: boolean } {
  const [tokens, setTokens] = useState<TokenMap>(() => cache ?? {});
  const [ready, setReady] = useState(cache !== null);
  useEffect(() => {
    if (cache) return;
    let live = true;
    fetchTokenRegistry()
      .then((t) => {
        if (live) {
          setTokens(t);
          setReady(true);
        }
      })
      .catch(() => {
        // Registry is cosmetic — fall back to A/B labels, stay "ready".
        if (live) setReady(true);
      });
    return () => {
      live = false;
    };
  }, []);
  return { tokens, ready };
}

/** Ticker for a color, or the side fallback (`A`/`B`) when unknown. */
export function tokenTicker(tokens: TokenMap, color: string | null | undefined, fallback: string): string {
  return tokenLabel(tokens, color, fallback);
}

/** Atomic-unit amount → display amount using the token's decimals. */
export function fmtTokens(tokens: TokenMap, color: string | null | undefined, amount: string | number | bigint | null | undefined): string {
  return formatTokenAmount(tokens, color, amount);
}
