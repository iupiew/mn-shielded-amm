import { describe, expect, it } from 'vitest';
import type { PoolBalance, PoolState } from 'mn-amm-api/dist/api/src/amm/types.js';
import { marketMaker, meanReversion, mulberry32, netWorthA, randomBaseline, maybeFaucet, type StrategyContext } from '../src/strategies.js';

function pool(overrides: Partial<PoolState> = {}): PoolState {
  return {
    reserveA: 1_000_000n,
    reserveB: 1_000_000n,
    lpSupply: 1_000_000n,
    seeded: true,
    colorAHex: 'aa'.repeat(32),
    colorBHex: 'bb'.repeat(32),
    colorLpHex: 'cc'.repeat(32),
    ...overrides,
  } as PoolState;
}

function balance(overrides: Partial<PoolBalance> = {}): PoolBalance {
  return {
    coinA: [],
    coinB: [],
    totalA: 1_000_000n,
    totalB: 1_000_000n,
    lpCoins: [],
    totalLp: 0n,
    other: [],
    ...overrides,
  } as PoolBalance;
}

function ctx(overrides: Partial<StrategyContext> = {}): StrategyContext {
  return {
    pool: pool(),
    balance: balance(),
    price: 1,
    recentPrices: [1, 1, 1],
    rng: mulberry32(42),
    ...overrides,
  };
}

describe('marketMaker', () => {
  const mm = marketMaker(25_000n);

  it('holds while price is inside the band', () => {
    const d = mm.decide(ctx({ price: 1.002, recentPrices: [1, 1.001, 1.002] }));
    expect(d.kind).toBe('hold');
  });

  it('sells A when price is above the recent average', () => {
    const d = mm.decide(ctx({ price: 1.02, recentPrices: [1, 1, 1.02] }));
    expect(d).toMatchObject({ kind: 'swap', side: 'AtoB', amountIn: 25_000n });
  });

  it('buys A when price is below the recent average', () => {
    const d = mm.decide(ctx({ price: 0.98, recentPrices: [1, 1, 0.98] }));
    expect(d).toMatchObject({ kind: 'swap', side: 'BtoA', amountIn: 25_000n });
  });

  it('holds when the selling side lacks inventory', () => {
    const d = mm.decide(ctx({ price: 1.02, recentPrices: [1, 1, 1.02], balance: balance({ totalA: 100n }) }));
    expect(d.kind).toBe('hold');
  });

  it('holds on an unseeded pool', () => {
    const d = mm.decide(ctx({ pool: pool({ seeded: false }) }));
    expect(d.kind).toBe('hold');
  });
});

describe('meanReversion', () => {
  const mr = meanReversion(0.01, 80_000n);

  it('fades a >1% upward dislocation with a full-size sell', () => {
    const d = mr.decide(ctx({ price: 1.02, recentPrices: [1, 1.005, 1.02] }));
    expect(d).toMatchObject({ kind: 'swap', side: 'AtoB', amountIn: 80_000n });
  });

  it('fades a >1% downward dislocation with a full-size buy', () => {
    const d = mr.decide(ctx({ price: 0.97, recentPrices: [1, 0.99, 0.97] }));
    expect(d).toMatchObject({ kind: 'swap', side: 'BtoA', amountIn: 80_000n });
  });

  it('holds inside the threshold', () => {
    const d = mr.decide(ctx({ price: 1.005, recentPrices: [1, 1, 1.005] }));
    expect(d.kind).toBe('hold');
  });
});

describe('randomBaseline', () => {
  it('always holds when the roll exceeds the act probability', () => {
    const rb = randomBaseline(0.35);
    const d = rb.decide(ctx({ rng: () => 0.9 }));
    expect(d.kind).toBe('hold');
  });

  it('acts deterministically with a seeded rng', () => {
    const rb = randomBaseline(1.0, 40_000n);
    const d1 = rb.decide(ctx({ rng: mulberry32(7) }));
    const d2 = rb.decide(ctx({ rng: mulberry32(7) }));
    expect(d1).toEqual(d2);
    if (d1.kind === 'swap') {
      expect(d1.amountIn).toBeGreaterThan(0n);
      expect(d1.amountIn).toBeLessThanOrEqual(40_000n);
    }
  });
});

describe('maybeFaucet', () => {
  it('mints when both sides are below the floor', () => {
    const d = maybeFaucet(ctx({ balance: balance({ totalA: 10n, totalB: 10n }) }), 100_000n, 500_000n);
    expect(d).toMatchObject({ kind: 'faucet', amountA: 500_000n, amountB: 500_000n });
  });

  it('returns null when the agent can act', () => {
    expect(maybeFaucet(ctx())).toBeNull();
  });
});

describe('netWorthA', () => {
  it('sums A + B·price at the current reserves', () => {
    // price = 2 (2 B per A); balance 1000 A + 2000 B → 1000 + 2000·2 = 5000
    const worth = netWorthA(
      balance({ totalA: 1000n, totalB: 2000n }),
      pool({ reserveA: 1_000_000n, reserveB: 2_000_000n }),
    );
    expect(worth).toBeCloseTo(5000, 6);
  });

  it('adds the LP claim on both reserves', () => {
    // base 1000 A + 2000 B·2 = 5000; holder owns 50% of supply →
    // +0.5·(1000 A + 2000 B·2) = +2500 → 7500
    const worth = netWorthA(
      balance({ totalA: 1000n, totalB: 2000n, totalLp: 500n }),
      pool({ reserveA: 1_000n, reserveB: 2_000n, lpSupply: 1_000n }),
    );
    expect(worth).toBeCloseTo(7500, 6);
  });
});
