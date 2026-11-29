/**
 * Token registry types and pure helpers — a color-hex → token metadata map.
 *
 * Midnight pool coins are identified by their 32-byte color, which the
 * contract derives from the deployment; humans think in tickers. This module
 * is the shared display layer: `tokens.json` (see ./token-registry.js) maps
 * colors to `{ticker, name, decimals}`, and consumers (UI panes, CLI output
 *, chart titles) fall back to A/B labels when a color is unknown.
 * No node-only imports: safe to bundle anywhere.
 * @module
 */

/** 64-hex coin color (lowercase; inputs are normalized before lookup). */
export type ColorHex = string;

/** Human-facing metadata for one pool token. */
export interface TokenMeta {
  /** Short symbol (e.g. "NIGHT", "mUSD"). */
  readonly ticker: string;
  /** Full display name (e.g. "NIGHT", "mUSD stablecoin"). */
  readonly name: string;
  /** Fractional digits for atomic-unit formatting (default assumption: 6). */
  readonly decimals: number;
}

/** Shape of a `tokens.json` file. */
export interface TokenRegistryFile {
  readonly tokens: Record<ColorHex, TokenMeta>;
}

const COLOR_RE = /^[0-9a-f]{64}$/;

/**
 * Parse a token registry file's JSON content. Missing/blank content reads as
 * empty — like the pool browsers view, a registry that cannot load must not
 * brick the UI; malformed color keys are skipped, `null` fields fall back
 * to defaults (ticker → "???", decimals → 6).
 */
export function parseTokenRegistry(content: string | null | undefined): Record<ColorHex, TokenMeta> {
  if (!content || !content.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return {};
  }
  if (typeof parsed !== 'object' || parsed === null) return {};
  const raw = (parsed as TokenRegistryFile).tokens;
  if (typeof raw !== 'object' || raw === null) return {};
  const out: Record<ColorHex, TokenMeta> = {};
  for (const [color, meta] of Object.entries(raw)) {
    const key = color.toLowerCase();
    if (!COLOR_RE.test(key) || typeof meta !== 'object' || meta === null) continue;
    const m = meta as Partial<TokenMeta>;
    out[key] = {
      ticker: typeof m.ticker === 'string' && m.ticker ? m.ticker : '???',
      name: typeof m.name === 'string' && m.name ? m.name : m.ticker ?? '???',
      decimals: Number.isFinite(m.decimals) && (m.decimals as number) >= 0 && (m.decimals as number) <= 24 ? (m.decimals as number) : 6,
    };
  }
  return out;
}

/**
 * Resolve the human label for one color: the registered ticker, else the
 * caller's side label (`A`/`B`) — every consumer keeps working without a
 * registry entry.
 */
export function tokenLabel(registry: Record<ColorHex, TokenMeta>, color: string | null | undefined, sideFallback: string): string {
  if (!color) return sideFallback;
  const meta = registry[color.toLowerCase()];
  return meta ? meta.ticker : sideFallback;
}

/** Format an atomic-unit amount (string|bigint|number) with token decimals. */
export function formatTokenAmount(
  registry: Record<ColorHex, TokenMeta>,
  color: string | null | undefined,
  amount: string | number | bigint | null | undefined,
): string {
  const meta = color ? registry[color.toLowerCase()] : undefined;
  const decimals = meta?.decimals ?? 0;
  const n = typeof amount === 'bigint' ? Number(amount) : Number(amount ?? 0);
  if (!Number.isFinite(n)) return '?';
  return (n / 10 ** decimals).toLocaleString('en-US', { maximumFractionDigits: decimals });
}
