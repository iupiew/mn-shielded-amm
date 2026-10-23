/**
 * Narrow AMM client surface the TUI consumes — PreprodAmm (preprod) and the
 * offline demo both satisfy it structurally, so app.tsx stays transport-agnostic.
 * @module
 */

import type { HistoryAmmSource } from 'mn-amm-api/dist/api/src/amm/history.js';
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

export interface AmmVault {
  record(...coins: readonly (PoolCoin | WalletCoin)[]): void;
  consume(coin: WalletCoin): void;
}

export interface AmmApiSurface extends HistoryAmmSource {
  isPaused(): Promise<boolean>;
  balance(): Promise<PoolBalance>;
  quote(side: SwapSide, amountIn: bigint, slippageBps?: number): Promise<Quote>;
  quoteAddLiquidity(amountA: bigint, amountB: bigint, slippageBps?: number): Promise<AddLiquidityQuote>;
  quoteRemoveLiquidity(lpAmount: bigint, slippageBps?: number): Promise<RemoveLiquidityQuote>;
  faucet(options?: FaucetOptions): Promise<[PoolCoin, PoolCoin]>;
  swap(options: SwapOptions): Promise<SwapResult>;
  addLiquidity(options: AddLiquidityOptions): Promise<AddLiquidityResult>;
  removeLiquidity(options: RemoveLiquidityOptions): Promise<RemoveLiquidityResult>;
}

export interface AmmClient {
  readonly api: AmmApiSurface;
  readonly vault?: AmmVault;
  close(): void;
}
