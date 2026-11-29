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
  /** Coin colors carried for token-name resolution (rarely written — first line only). */
  readonly colorAHex?: string;
  readonly colorBHex?: string;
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

/** One OHLC candle over pool-sample prices; time is unix seconds (UTC bucket start). */
export interface Candle {
  readonly time: number;
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  /** Samples that landed in the bucket (activity hint for the chart). */
  readonly count: number;
}

/**
 * Bucket pool samples into OHLC candles (price = reserveB/reserveA).
 * Unpriced (empty/unseeded) samples are skipped; output is ascending by time.
 */
export function buildCandles(samples: readonly PoolSample[], bucketSec = 60): Candle[] {
  if (bucketSec < 1 || !Number.isFinite(bucketSec)) throw new Error(`bucketSec must be >= 1, got ${bucketSec}`);
  const byBucket = new Map<number, { open: number; high: number; low: number; close: number; count: number }>();
  for (const s of [...samples].sort((a, b) => a.ts - b.ts)) {
    const price = samplePrice(s);
    if (price === null) continue;
    const time = Math.floor(s.ts / 1000 / bucketSec) * bucketSec;
    const cur = byBucket.get(time);
    if (!cur) {
      byBucket.set(time, { open: price, high: price, low: price, close: price, count: 1 });
    } else {
      cur.high = Math.max(cur.high, price);
      cur.low = Math.min(cur.low, price);
      cur.close = price;
      cur.count += 1;
    }
  }
  return [...byBucket.entries()].map(([time, c]) => ({ time, ...c })).sort((a, b) => a.time - b.time);
}

/** Entry/exit leg of one agent's swap, derived for chart markers (dots only). */
export interface PositionMark {
  /** Unix seconds — same scale as Candle.time. */
  readonly time: number;
  readonly agent: string;
  /** `entry` opens a leg; `exit` closes the oldest open leg of the other side. */
  readonly leg: 'entry' | 'exit';
  readonly swapSide: SwapSide;
  readonly price: number;
  readonly amountIn: number;
}

/**
 * Pair each agent's swaps into entry/exit legs (FIFO per agent, first swap
 * is always an entry). An opposite-side swap closes the oldest open leg;
 * same-side swaps stack as new entries. No PnL math — dots only.
 */
export function buildPositionMarks(trades: readonly TradeEvent[]): PositionMark[] {
  const openByAgent = new Map<string, SwapSide[]>();
  const marks: PositionMark[] = [];
  for (const t of trades) {
    if (t.kind !== 'swap' || !t.side || !Number.isFinite(t.price)) continue;
    const open = openByAgent.get(t.agent) ?? [];
    const oldest = open[0];
    const leg: 'entry' | 'exit' = oldest !== undefined && oldest !== t.side ? 'exit' : 'entry';
    if (leg === 'exit') open.shift();
    else open.push(t.side);
    openByAgent.set(t.agent, open);
    marks.push({
      time: Math.floor(t.ts / 1000),
      agent: t.agent,
      leg,
      swapSide: t.side,
      price: t.price,
      amountIn: t.amountIn !== undefined && Number.isFinite(Number(t.amountIn)) ? Number(t.amountIn) : 0,
    });
  }
  return marks;
}

/**
 * Nice bucket sizes (seconds) for a target candle count; picks the smallest
 * bucket that keeps the span under ~target buckets.
 */
export function chooseBucketSec(spanSec: number, targetCandles = 240): number {
  const NICE = [10, 30, 60, 120, 300, 600, 1800, 3600, 7200, 21600, 43200, 86400];
  const needed = spanSec / Math.max(1, targetCandles);
  return NICE.find((b) => b >= needed) ?? NICE[NICE.length - 1]!;
}
