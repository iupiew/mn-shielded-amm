/**
 * Scripted trading strategies — pure decision functions, no I/O, fully
 * unit-testable. The runner (../runner.js) feeds them a context snapshot and
 * executes the returned decision through the AMM api.
 * @module
 */

import type { PoolBalance, PoolState } from 'mn-amm-api/dist/api/src/amm/types.js';
import { stateToSample } from 'mn-amm-api/dist/api/src/amm/history-core.js';

/**
 * Portfolio value in A-units: coins + B·price + the holder's LP claim on both
 * reserves. Marked at the current pool ratio.
 */
export function netWorthA(balance: PoolBalance, pool: PoolState): number {
  const sample = stateToSample(pool);
  const price = Number(sample.reserveA) > 0 ? Number(sample.reserveB) / Number(sample.reserveA) : null;
  const totalA = Number(balance.totalA);
  const totalB = Number(balance.totalB);
  const lp = Number(balance.totalLp);
  const supply = Number(pool.lpSupply);
  if (price === null) return totalA;
  const lpShare = supply > 0 ? lp / supply : 0;
  return totalA + totalB * price + lpShare * (Number(pool.reserveA) + Number(pool.reserveB) * price);
}

export type SwapSide = 'AtoB' | 'BtoA';

export type StrategyDecision =
  | { readonly kind: 'hold'; readonly reason: string }
  | { readonly kind: 'faucet'; readonly amountA: bigint; readonly amountB: bigint; readonly reason: string }
  | { readonly kind: 'swap'; readonly side: SwapSide; readonly amountIn: bigint; readonly reason: string };

export interface StrategyContext {
  readonly pool: PoolState;
  readonly balance: PoolBalance;
  /** Current price (B per A); null when the pool has no A reserves. */
  readonly price: number | null;
  /** Recent observed prices, oldest→newest (including the current one). */
  readonly recentPrices: readonly number[];
  /** Injectable randomness (default Math.random) — seed in tests for determinism. */
  readonly rng: () => number;
}

export interface Strategy {
  readonly id: string;
  readonly label: string;
  decide(ctx: StrategyContext): StrategyDecision;
}

const SLIPPAGE_BPS = 100; // 1% — demo-grade tolerance

/** Deterministic-ish rng helper for demos: mulberry32. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Market maker: keeps an eye on both directions; sells A when the price is
 * above its recent average, buys A when below — small clips, wide coverage.
 * Effectively quotes both sides of the book with a mean-reversion edge.
 */
export function marketMaker(clip = 25_000n): Strategy {
  return {
    id: 'market-maker',
    label: `market-maker (clip ${clip} units)`,
    decide(ctx) {
      if (!ctx.pool.seeded || ctx.price === null) return { kind: 'hold', reason: 'pool not ready' };
      const avg = average(ctx.recentPrices.slice(0, -1));
      if (avg === null) return { kind: 'hold', reason: 'warming up' };
      const spread = (ctx.price - avg) / avg;
      if (spread > 0.004 && ctx.balance.totalA >= clip) {
        return { kind: 'swap', side: 'AtoB', amountIn: clip, reason: `price ${ctx.price.toFixed(6)} > avg ${avg.toFixed(6)} — sell A` };
      }
      if (spread < -0.004 && ctx.balance.totalB >= clip) {
        return { kind: 'swap', side: 'BtoA', amountIn: clip, reason: `price ${ctx.price.toFixed(6)} < avg ${avg.toFixed(6)} — buy A` };
      }
      return { kind: 'hold', reason: `inside band (spread ${(spread * 100).toFixed(3)}%)` };
    },
  };
}

/**
 * Mean reversion: waits for a bigger dislocation from the running average,
 * then takes the opposing side with a larger size. Fewer, bigger trades.
 */
export function meanReversion(threshold = 0.01, size = 80_000n): Strategy {
  return {
    id: 'mean-reversion',
    label: `mean-reversion (±${(threshold * 100).toFixed(1)}%, size ${size})`,
    decide(ctx) {
      if (!ctx.pool.seeded || ctx.price === null) return { kind: 'hold', reason: 'pool not ready' };
      const avg = average(ctx.recentPrices.slice(0, -1));
      if (avg === null) return { kind: 'hold', reason: 'warming up' };
      const dev = (ctx.price - avg) / avg;
      if (dev > threshold && ctx.balance.totalA >= size) {
        return { kind: 'swap', side: 'AtoB', amountIn: size, reason: `+${(dev * 100).toFixed(2)}% above avg — fade it` };
      }
      if (dev < -threshold && ctx.balance.totalB >= size) {
        return { kind: 'swap', side: 'BtoA', amountIn: size, reason: `${(dev * 100).toFixed(2)}% below avg — fade it` };
      }
      return { kind: 'hold', reason: `dev ${(dev * 100).toFixed(2)}% within ±${(threshold * 100).toFixed(1)}%` };
    },
  };
}

/**
 * Random baseline: acts on a fixed fraction of ticks with a random side and
 * size. The control group — a real strategy should beat it over time.
 */
export function randomBaseline(actProbability = 0.35, maxClip = 40_000n): Strategy {
  return {
    id: 'random',
    label: `random baseline (p=${actProbability}, clip≤${maxClip})`,
    decide(ctx) {
      if (!ctx.pool.seeded) return { kind: 'hold', reason: 'pool not ready' };
      if (ctx.rng() > actProbability) return { kind: 'hold', reason: 'rolled a rest' };
      const amountIn = BigInt(Math.max(1, Math.floor(ctx.rng() * Number(maxClip))));
      const side: SwapSide = ctx.rng() < 0.5 ? 'AtoB' : 'BtoA';
      const held = side === 'AtoB' ? ctx.balance.totalA : ctx.balance.totalB;
      if (held < amountIn) return { kind: 'hold', reason: `insufficient ${side === 'AtoB' ? 'A' : 'B'}` };
      return { kind: 'swap', side, amountIn, reason: 'random draw' };
    },
  };
}

/** Top-up faucet when an agent is too low on both sides to act. */
export function maybeFaucet(ctx: StrategyContext, minUnits = 100_000n, mint = 500_000n): StrategyDecision | null {
  if (ctx.balance.totalA < minUnits && ctx.balance.totalB < minUnits) {
    return { kind: 'faucet', amountA: mint, amountB: mint, reason: `both sides low (A=${ctx.balance.totalA}, B=${ctx.balance.totalB})` };
  }
  return null;
}

export const ALL_STRATEGIES: readonly (() => Strategy)[] = [
  () => marketMaker(),
  () => meanReversion(),
  () => randomBaseline(),
];

/**
 * Catalog entry for plug'n'play discovery — what `mn-amm agent strategies`
 * lists and what `agent run --strategy <id>` resolves against. `agentId` is
 * the short slug used for history files (`agents/<id>.jsonl`), live.json
 * sessions and trade-journal attribution.
 */
export interface StrategyMeta {
  readonly id: string;
  readonly agentId: string;
  readonly label: string;
  readonly blurb: string;
  /** Suggested starting allocation (units of each color), minted once at session start. */
  readonly defaultCapitalA: bigint;
  readonly defaultCapitalB: bigint;
  create(): Strategy;
}

export const STRATEGY_REGISTRY: readonly StrategyMeta[] = [
  {
    id: 'market-maker',
    agentId: 'mm',
    label: 'market-maker',
    blurb: 'Quotes both sides: sells A when price is above its recent average, buys when below. Small 25k clips, wide coverage.',
    defaultCapitalA: 500_000n,
    defaultCapitalB: 500_000n,
    create: () => marketMaker(),
  },
  {
    id: 'mean-reversion',
    agentId: 'mr',
    label: 'mean-reversion',
    blurb: 'Waits for a bigger (±1%) dislocation from the running average, then fades it with larger 80k clips. Fewer, bigger trades.',
    defaultCapitalA: 500_000n,
    defaultCapitalB: 500_000n,
    create: () => meanReversion(),
  },
  {
    id: 'random',
    agentId: 'rnd',
    label: 'random baseline',
    blurb: 'Control group: random side and size (≤40k) on 35% of ticks. A real strategy should beat it over time.',
    defaultCapitalA: 500_000n,
    defaultCapitalB: 500_000n,
    create: () => randomBaseline(),
  },
];

/** Look up catalog metadata by strategy id (or agent slug, e.g. "mm"). */
export function strategyMeta(id: string): StrategyMeta | undefined {
  return STRATEGY_REGISTRY.find((m) => m.id === id || m.agentId === id);
}

function average(values: readonly number[]): number | null {
  const priced = values.filter((v) => Number.isFinite(v) && v > 0);
  if (priced.length === 0) return null;
  return priced.reduce((a, b) => a + b, 0) / priced.length;
}

export { SLIPPAGE_BPS };
