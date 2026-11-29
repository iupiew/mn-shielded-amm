import type { PoolState } from 'mn-amm-api/dist/api/src/amm/types.js';
import { fmtBig, fmtPrice } from '../lib/format';
import { fmtTokens, tokenTicker, useTokens } from '../lib/tokens';

interface PoolStatsStripProps {
  readonly pool: PoolState | null;
  readonly poolError: string | null;
  readonly poolUpdatedAt: Date | null;
  readonly paused: boolean | null;
  readonly pausedError: string | null;
  readonly busy: string | null;
  readonly onRefresh: () => void;
}

/** Compact reserves/price strip (the old pool card, slimmed down). */
export function PoolStatsStrip({
  pool,
  poolError,
  poolUpdatedAt,
  paused,
  pausedError,
  busy,
  onRefresh,
}: PoolStatsStripProps) {
  const pausedNow = paused === true;
  const { tokens } = useTokens();
  const tokenA = tokenTicker(tokens, pool?.colorAHex, 'A');
  const tokenB = tokenTicker(tokens, pool?.colorBHex, 'B');
  return (
    <section className="card stats-strip" data-testid="pool-card">
      <div className="card-head">
        <h2>Pool · {tokenA}/{tokenB}</h2>
        <div className="badges">
          {pool?.seeded === false && (
            <span className="badge badge-amber" data-testid="unseeded-badge">
              unseeded
            </span>
          )}
          {paused === null && <span className="badge badge-amber">checking…</span>}
          {pausedNow && (
            <span className="badge badge-red" data-testid="paused-badge">
              paused
            </span>
          )}
          {pool?.seeded && paused === false && (
            <span className="badge badge-green" data-testid="live-badge">
              live
            </span>
          )}
        </div>
      </div>
      {!pool ? (
        <div className="empty">
          {poolError ? (
            <span className="err-text">{poolError}</span>
          ) : (
            <>
              <span className="spinner" /> Loading pool state…
            </>
          )}
        </div>
      ) : (
        <>
          <div className="stats-grid">
            <div className="stat">
              <span className="stat-label">{tokenA} reserve</span>
              <span className="stat-value">{fmtTokens(tokens, pool.colorAHex, pool.reserveA)}</span>
            </div>
            <div className="stat">
              <span className="stat-label">{tokenB} reserve</span>
              <span className="stat-value">{fmtTokens(tokens, pool.colorBHex, pool.reserveB)}</span>
            </div>
            <div className="stat">
              <span className="stat-label">1 {tokenA} costs</span>
              <span className="stat-value tabular-nums">{fmtPrice(pool.reserveB, pool.reserveA)} {tokenB}</span>
            </div>
            <div className="stat">
              <span className="stat-label">1 {tokenB} costs</span>
              <span className="stat-value tabular-nums">{fmtPrice(pool.reserveA, pool.reserveB)} {tokenA}</span>
            </div>
            <div className="stat">
              <span className="stat-label">LP supply</span>
              <span className="stat-value">{fmtBig(pool.lpSupply)}</span>
            </div>
          </div>
          <div className="card-foot">
            <span className="dim small">
              fee 0.3% (retained in pool) · verified shielded tokens
              {poolUpdatedAt ? ` · updated ${poolUpdatedAt.toLocaleTimeString()}` : ''}
              {poolError ? ` · ${poolError}` : ''}
            </span>
            <button
              className="btn btn-ghost btn-sm"
              onClick={onRefresh}
              disabled={busy !== null}
              data-testid="pool-refresh"
            >
              Refresh
            </button>
          </div>
        </>
      )}
      {pausedError && <span className="err-text">{pausedError}</span>}
    </section>
  );
}
