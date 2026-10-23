/**
 * Offline demo AMM — a simulated constant-product pool implementing the same
 * AmmClient surface as preprod, so every pane renders and actions "execute"
 * without a node, wallet serve, or prover. Used by `mn-amm-tui --demo`.
 *
 * Behavior mirrors the real circuit economics: 0.3% swap fee retained in the
 * pool, Uniswap-v2-style first-mint LP supply, floor division on all payouts.
 * A gentle random walk on reserveB keeps the dashboard/chart alive while idle.
 * @module
 */

import { randomBytes } from 'node:crypto';
import { BehaviorSubject } from 'rxjs';
import type {
  AddLiquidityOptions,
  AddLiquidityQuote,
  AddLiquidityResult,
  FaucetOptions,
  PoolBalance,
  PoolCoin,
  PoolState,
  Quote,
  RemoveLiquidityOptions,
  RemoveLiquidityQuote,
  RemoveLiquidityResult,
  SwapOptions,
  SwapResult,
  SwapSide,
  WalletCoin,
} from 'mn-amm-api/dist/api/src/amm/types.js';
import type { AmmApiSurface, AmmClient } from './client.js';

const COLOR_A = 'a1'.repeat(32);
const COLOR_B = 'b2'.repeat(32);
const COLOR_LP = 'c3'.repeat(32);
const FEE_NUM = 997n;
const FEE_DEN = 1000n;
const DRIFT_MS = 5_000;
const DRIFT_BPS = 30n; // ±0.3% per tick

function hex(bytes: number): string {
  return randomBytes(bytes).toString('hex');
}

/** isqrt for bigint (initial LP supply = floor(sqrt(a·b))). */
function isqrt(value: bigint): bigint {
  if (value < 2n) return value;
  let x = value;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + value / x) / 2n;
  }
  return x;
}

/** Simulated proof/commit latency so busy states and spinners are visible. */
function latency(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 200 + Math.random() * 300));
}

export function createDemoAmm(): AmmClient {
  let reserveA = 1_000_000n;
  let reserveB = 2_000_000n;
  let lpSupply = isqrt(reserveA * reserveB);
  let paused = false;
  const wallet: WalletCoin[] = [
    { nonceHex: hex(16), colorHex: COLOR_A, value: 5_000_000n },
    { nonceHex: hex(16), colorHex: COLOR_B, value: 5_000_000n },
  ];
  let driftTimer: ReturnType<typeof setInterval> | undefined;

  const poolState = (): PoolState => ({
    reserveA,
    reserveB,
    seeded: reserveA > 0n && reserveB > 0n,
    colorAHex: COLOR_A,
    colorBHex: COLOR_B,
    colorLpHex: COLOR_LP,
    lpSupply,
  });

  // BehaviorSubject replays the current state to late subscribers (the sampler,
  // the app's state$ hook), so demo history fills from t=0 like preprod.
  const states = new BehaviorSubject<PoolState>(poolState());

  const pushState = (): void => states.next(poolState());

  const total = (colorHex: string): bigint =>
    wallet.filter((c) => c.colorHex === colorHex).reduce((sum, c) => sum + c.value, 0n);

  const balance = (): PoolBalance => {
    const coinA = wallet.filter((c) => c.colorHex === COLOR_A);
    const coinB = wallet.filter((c) => c.colorHex === COLOR_B);
    const lpCoins = wallet.filter((c) => c.colorHex === COLOR_LP);
    return {
      coinA,
      coinB,
      totalA: coinA.reduce((s, c) => s + c.value, 0n),
      totalB: coinB.reduce((s, c) => s + c.value, 0n),
      lpCoins,
      totalLp: lpCoins.reduce((s, c) => s + c.value, 0n),
      otherCoins: wallet.filter((c) => ![COLOR_A, COLOR_B, COLOR_LP].includes(c.colorHex)),
    };
  };

  /** Spend `amount` of `colorHex` from the wallet (first-fit over coins). */
  const consume = (colorHex: string, amount: bigint): void => {
    if (total(colorHex) < amount) throw new Error(`insufficient demo balance for ${colorHex.slice(0, 8)}…`);
    let need = amount;
    for (let i = 0; i < wallet.length && need > 0n; i++) {
      const coin = wallet[i];
      if (!coin || coin.colorHex !== colorHex) continue;
      if (coin.value <= need) {
        need -= coin.value;
        wallet.splice(i, 1);
        i -= 1;
      } else {
        wallet[i] = { ...coin, value: coin.value - need };
        need = 0n;
      }
    }
  };

  const mint = (colorHex: string, value: bigint): WalletCoin => {
    const coin: WalletCoin = { nonceHex: hex(16), colorHex, value };
    wallet.push(coin);
    return coin;
  };

  const outCoin = (colorHex: string, value: bigint): PoolCoin => ({
    nonce: randomBytes(16),
    color: Buffer.from(colorHex, 'hex'),
    value,
  });

  const quote = (side: SwapSide, amountIn: bigint, slippageBps = 0): Quote => {
    if (amountIn <= 0n) throw new Error('amountIn must be positive');
    const reserveIn = side === 'AtoB' ? reserveA : reserveB;
    const reserveOut = side === 'AtoB' ? reserveB : reserveA;
    const amountInWithFee = amountIn * FEE_NUM;
    const amountOut = (amountInWithFee * reserveOut) / (reserveIn * FEE_DEN + amountInWithFee);
    if (amountOut <= 0n) throw new Error('swap output rounds to zero');
    const minAmountOut = (amountOut * (10_000n - BigInt(slippageBps))) / 10_000n;
    return { side, amountIn, reserveIn, reserveOut, amountOut, minAmountOut };
  };

  const api: AmmApiSurface = {
    poolState: async () => poolState(),
    state$: () => states.asObservable(),
    isPaused: async () => paused,
    balance: async () => balance(),
    quote: async (side, amountIn, slippageBps) => {
      await latency();
      return quote(side, amountIn, slippageBps);
    },
    quoteAddLiquidity: async (amountA: bigint, amountB: bigint, slippageBps = 0): Promise<AddLiquidityQuote> => {
      await latency();
      if (lpSupply === 0n) throw new Error('demo pool not seeded');
      const lpOut = (amountA * lpSupply) / reserveA < (amountB * lpSupply) / reserveB
        ? (amountA * lpSupply) / reserveA
        : (amountB * lpSupply) / reserveB;
      const minLpOut = (lpOut * (10_000n - BigInt(slippageBps))) / 10_000n;
      return { amountA, amountB, reserveA, reserveB, lpSupply, lpOut, minLpOut };
    },
    quoteRemoveLiquidity: async (lpAmount: bigint, slippageBps = 0): Promise<RemoveLiquidityQuote> => {
      await latency();
      if (lpSupply === 0n || lpAmount > lpSupply) throw new Error('invalid LP amount');
      const aOut = (lpAmount * reserveA) / lpSupply;
      const bOut = (lpAmount * reserveB) / lpSupply;
      const tolerance = 10_000n - BigInt(slippageBps);
      return {
        lpAmount,
        reserveA,
        reserveB,
        lpSupply,
        aOut,
        bOut,
        minA: (aOut * tolerance) / 10_000n,
        minB: (bOut * tolerance) / 10_000n,
      };
    },
    faucet: async (options: FaucetOptions = {}): Promise<[PoolCoin, PoolCoin]> => {
      await latency();
      const amountA = options.amountA ?? 1_000_000n;
      const amountB = options.amountB ?? 1_000_000n;
      mint(COLOR_A, amountA);
      mint(COLOR_B, amountB);
      return [outCoin(COLOR_A, amountA), outCoin(COLOR_B, amountB)];
    },
    swap: async (options: SwapOptions): Promise<SwapResult> => {
      await latency();
      if (paused) throw new Error('pool paused');
      const q = quote(options.side, options.amountIn, options.slippageBps ?? 0);
      if (q.amountOut < q.minAmountOut) throw new Error('slippage tolerance exceeded');
      consume(options.side === 'AtoB' ? COLOR_A : COLOR_B, options.amountIn);
      if (options.side === 'AtoB') {
        reserveA += options.amountIn;
        reserveB -= q.amountOut;
      } else {
        reserveB += options.amountIn;
        reserveA -= q.amountOut;
      }
      mint(options.side === 'AtoB' ? COLOR_B : COLOR_A, q.amountOut);
      pushState();
      return { txId: hex(32), quote: q, coin: { nonceHex: hex(16), colorHex: options.side === 'AtoB' ? COLOR_A : COLOR_B, value: options.amountIn } };
    },
    addLiquidity: async (options: AddLiquidityOptions): Promise<AddLiquidityResult> => {
      await latency();
      if (paused) throw new Error('pool paused');
      if (lpSupply === 0n) throw new Error('demo pool not seeded');
      const lpOut = (options.amountA * lpSupply) / reserveA < (options.amountB * lpSupply) / reserveB
        ? (options.amountA * lpSupply) / reserveA
        : (options.amountB * lpSupply) / reserveB;
      const minLpOut = (lpOut * (10_000n - BigInt(options.slippageBps ?? 0n))) / 10_000n;
      if (lpOut < minLpOut) throw new Error('slippage tolerance exceeded');
      consume(COLOR_A, options.amountA);
      consume(COLOR_B, options.amountB);
      reserveA += options.amountA;
      reserveB += options.amountB;
      lpSupply += lpOut;
      mint(COLOR_LP, lpOut);
      pushState();
      const q: AddLiquidityQuote = {
        amountA: options.amountA,
        amountB: options.amountB,
        reserveA: reserveA - options.amountA,
        reserveB: reserveB - options.amountB,
        lpSupply: lpSupply - lpOut,
        lpOut,
        minLpOut,
      };
      return {
        txId: hex(32),
        quote: q,
        lpCoin: outCoin(COLOR_LP, lpOut),
        coinA: { nonceHex: hex(16), colorHex: COLOR_A, value: options.amountA },
        coinB: { nonceHex: hex(16), colorHex: COLOR_B, value: options.amountB },
      };
    },
    removeLiquidity: async (options: RemoveLiquidityOptions): Promise<RemoveLiquidityResult> => {
      await latency();
      if (paused) throw new Error('pool paused');
      if (lpSupply === 0n || options.lpAmount > lpSupply) throw new Error('invalid LP amount');
      const aOut = (options.lpAmount * reserveA) / lpSupply;
      const bOut = (options.lpAmount * reserveB) / lpSupply;
      const tolerance = 10_000n - BigInt(options.slippageBps ?? 0);
      const minA = (aOut * tolerance) / 10_000n;
      const minB = (bOut * tolerance) / 10_000n;
      if (aOut < minA || bOut < minB) throw new Error('slippage tolerance exceeded');
      consume(COLOR_LP, options.lpAmount);
      reserveA -= aOut;
      reserveB -= bOut;
      lpSupply -= options.lpAmount;
      mint(COLOR_A, aOut);
      mint(COLOR_B, bOut);
      pushState();
      const q: RemoveLiquidityQuote = {
        lpAmount: options.lpAmount,
        reserveA: reserveA + aOut,
        reserveB: reserveB + bOut,
        lpSupply: lpSupply + options.lpAmount,
        aOut,
        bOut,
        minA,
        minB,
      };
      return {
        txId: hex(32),
        quote: q,
        lpCoin: { nonceHex: hex(16), colorHex: COLOR_LP, value: options.lpAmount },
        coins: [outCoin(COLOR_A, aOut), outCoin(COLOR_B, bOut)],
      };
    },
  };

  // Gentle idle drift so the dashboard/chart are visibly alive in demo mode.
  const startDrift = (): void => {
    driftTimer = setInterval(() => {
      if (paused || reserveB === 0n) return;
      const delta = (reserveB * DRIFT_BPS) / 10_000n;
      reserveB = Math.random() > 0.5 ? reserveB + delta : (reserveB > delta ? reserveB - delta : reserveB);
      pushState();
    }, DRIFT_MS);
    driftTimer.unref?.();
  };
  startDrift();

  return {
    api,
    close: () => {
      if (driftTimer) clearInterval(driftTimer);
      states.complete();
    },
  };
}
