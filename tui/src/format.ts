/** Display helpers — formatting only, no I/O. */

/** Group an integer string with thousands separators. */
export function fmtBig(n: bigint): string {
  const s = n.toString();
  const neg = s.startsWith('-');
  const body = neg ? s.slice(1) : s;
  return `${neg ? '-' : ''}${body.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
}

/** Ratio b/a as a fixed-decimals price string ('—' when a is 0). */
export function fmtPrice(a: bigint, b: bigint, dp = 6): string {
  if (a === 0n) return '—';
  return (Number(b) / Number(a)).toFixed(dp);
}

/** Human duration: 850ms / 12.3s / 2m15s. */
export function fmtDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  return `${m}m${Math.floor(s - m * 60)}s`;
}

/** Local HH:MM:SS for a timestamp ('—' when absent). */
export function fmtClock(at?: number): string {
  if (!at) return '—';
  return new Date(at).toLocaleTimeString('en-GB');
}

/** Redact a hex id: first8…last6 (identity-only rule for tx ids/contracts). */
export function redact(hex: string): string {
  if (!hex) return '—';
  if (hex.length <= 20) return hex;
  return `${hex.slice(0, 8)}…${hex.slice(-6)}`;
}

/** Error → display text, prefixed with AmmError code when present. */
export function errText(e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code;
  const msg = e instanceof Error ? e.message : String(e);
  return typeof code === 'string' && code ? `${code}: ${msg}` : msg;
}

/** Strict uint parse: digits only, no sign/whitespace. Empty → null. */
export function parseAmount(s: string): bigint | null {
  if (!/^\d{1,18}$/.test(s)) return null;
  return BigInt(s);
}
