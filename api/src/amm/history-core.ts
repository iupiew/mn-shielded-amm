/**
 * Pure pool-history types and helpers — shared by node (sampler/journal in
 * `./history.js`), the browser chart tab, and the TUI chart pane. No
 * node-only imports, safe to bundle anywhere.
 * @module
 */

import { type PoolState, type SwapSide } from './types.js';

/** One pool-state sample; bigint fields are decimal strings (JSON-safe). */
export interface PoolSample {
  readonly ts: number;
  readonly reserveA: string;
  readonly reserveB: string;
  readonly lpSupply: string;
}

export type TradeKind = 'swap' | 'addLiquidity' | 'removeLiquidity' | 'faucet' | 'seed';

export interface TradeEvent {
  readonly ts: number;
  /** Who acted: `'manual'` for humans/TUI, a bot id for agents. */
  readonly agent: string;
  readonly kind: TradeKind;
  readonly side?: SwapSide;
  readonly amountIn?: string;
  readonly amountOut?: string;
  readonly lp?: string;
  /** Price of one A in units of B (reserveB/reserveA) at trade time. */
  readonly price: number;
  readonly txId?: string;
}

/** Price of one A denominated in B; null for an empty/unseeded pool. */
export function samplePrice(s: Pick<PoolSample, 'reserveA' | 'reserveB'>): number | null {
  const a = Number(s.reserveA);
  const b = Number(s.reserveB);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0) return null;
  return b / a;
}

export function stateToSample(state: PoolState, ts = Date.now()): PoolSample {
  return {
    ts,
    reserveA: state.reserveA.toString(),
    reserveB: state.reserveB.toString(),
    lpSupply: state.lpSupply.toString(),
  };
}

/** Parse a JSONL buffer of pool samples (skips blank/unparseable lines). */
export function parsePoolSamples(text: string): PoolSample[] {
  const out: PoolSample[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        typeof (parsed as PoolSample).ts === 'number' &&
        typeof (parsed as PoolSample).reserveA === 'string' &&
        typeof (parsed as PoolSample).reserveB === 'string'
      ) {
        out.push(parsed as PoolSample);
      }
    } catch {
      // tolerate a torn trailing line from a crashed writer
    }
  }
  return out;
}

/** Parse a JSONL buffer of trade events (skips blank/unparseable lines). */
export function parseTradeEvents(text: string): TradeEvent[] {
  const out: TradeEvent[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        typeof (parsed as TradeEvent).ts === 'number' &&
        typeof (parsed as TradeEvent).agent === 'string' &&
        typeof (parsed as TradeEvent).kind === 'string'
      ) {
        out.push(parsed as TradeEvent);
      }
    } catch {
      // tolerate a torn trailing line from a crashed writer
    }
  }
  return out;
}
