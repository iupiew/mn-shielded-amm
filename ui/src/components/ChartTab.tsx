import { useMemo, useState } from 'react';
import type { PoolSample, TradeEvent } from 'mn-amm-api/dist/api/src/amm/history-core.js';
import { samplePrice } from 'mn-amm-api/dist/api/src/amm/history-core.js';
import { useHistoryFeed } from '../lib/chart-data';

/* Chart geometry (viewBox units; the SVG scales to its container). */
const W = 800;
const H = 280;
const PAD = { top: 16, right: 16, bottom: 28, left: 64 };

const TRADE_COLOR: Record<TradeEvent['kind'], string> = {
  swap: 'var(--accent, #6ea8fe)',
  addLiquidity: '#3fb950',
  removeLiquidity: '#d29922',
  faucet: '#8b949e',
  seed: '#8b949e',
};

interface Point {
  readonly x: number;
  readonly y: number;
  readonly sample: PoolSample;
  readonly price: number;
}

/** Scale samples into chart coordinates; null when fewer than 2 priced points. */
function buildPoints(samples: readonly PoolSample[]): { points: Point[]; minP: number; maxP: number } | null {
  const priced = samples
    .map((sample) => ({ sample, price: samplePrice(sample) }))
    .filter((p): p is { sample: PoolSample; price: number } => p.price !== null);
  if (priced.length < 2) return null;
  const ts0 = priced[0]!.sample.ts;
  const ts1 = priced[priced.length - 1]!.sample.ts;
  const span = Math.max(ts1 - ts0, 1);
  const prices = priced.map((p) => p.price);
  let minP = Math.min(...prices);
  let maxP = Math.max(...prices);
  if (minP === maxP) {
    // flat price — pad the band so the line isn't clipped on the edge
    minP *= 0.999;
    maxP *= 1.001;
  }
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const points = priced.map(({ sample, price }) => ({
    x: PAD.left + ((sample.ts - ts0) / span) * plotW,
    y: PAD.top + (1 - (price - minP) / (maxP - minP)) * plotH,
    sample,
    price,
  }));
  return { points, minP, maxP };
}

/** Map a trade's timestamp/price into the same coordinate space. */
function tradeCoords(trade: TradeEvent, points: readonly Point[], minP: number, maxP: number): { x: number; y: number } | null {
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last) return null;
  const span = Math.max(last.sample.ts - first.sample.ts, 1);
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const x = PAD.left + ((trade.ts - first.sample.ts) / span) * plotW;
  if (x < PAD.left - 4 || x > W - PAD.right + 4) return null; // outside window
  const y = PAD.top + (1 - (trade.price - minP) / (maxP - minP)) * plotH;
  return { x, y: Math.min(Math.max(y, PAD.top), H - PAD.bottom) };
}

function fmtTs(ts: number): string {
  return new Date(ts).toLocaleTimeString();
}

function tradeLabel(trade: TradeEvent): string {
  switch (trade.kind) {
    case 'swap':
      return trade.side === 'BtoA' ? 'swap B→A' : 'swap A→B';
    case 'addLiquidity':
      return 'add LP';
    case 'removeLiquidity':
      return 'remove LP';
    case 'faucet':
      return 'faucet';
    case 'seed':
      return 'seed';
  }
}

/** Chart tab: price line + trade markers + recent trades (shared JSONL feed). */
export function ChartTab() {
  const { samples, trades, updatedAt, error } = useHistoryFeed();
  const [hover, setHover] = useState<number | null>(null); // index into trades

  const geometry = useMemo(() => buildPoints(samples), [samples]);
  const visibleTrades = useMemo(() => {
    if (!geometry) return [];
    return trades
      .map((trade) => ({ trade, coords: tradeCoords(trade, geometry.points, geometry.minP, geometry.maxP) }))
      .filter((t): t is { trade: TradeEvent; coords: { x: number; y: number } } => t.coords !== null)
      .slice(-200);
  }, [trades, geometry]);

  const latest = samples[samples.length - 1];
  const latestPrice = latest ? samplePrice(latest) : null;
  const first = samples[0];
  const priceDelta =
    latest && first && samplePrice(latest) !== null && samplePrice(first) !== null && samplePrice(first)! > 0
      ? (samplePrice(latest)! - samplePrice(first)!) / samplePrice(first)!
      : null;

  const path = geometry ? geometry.points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ') : null;

  return (
    <div className="chart-layout">
      <section className="card span-2" data-testid="chart-card">
        <div className="card-head">
          <h2>Price · B per A</h2>
          <div className="badges">
            {latestPrice !== null && (
              <span className="badge" data-testid="chart-latest-price">
                {latestPrice.toFixed(6)}
                {priceDelta !== null && (
                  <span style={{ color: priceDelta >= 0 ? '#3fb950' : '#f85149', marginLeft: 6 }}>
                    {priceDelta >= 0 ? '▲' : '▼'} {(Math.abs(priceDelta) * 100).toFixed(2)}%
                  </span>
                )}
              </span>
            )}
            <span className="badge badge-dim">{samples.length} pts</span>
            {updatedAt && <span className="badge badge-dim">{updatedAt.toLocaleTimeString()}</span>}
          </div>
        </div>
        {error && <div className="banner banner-error">history feed: {error}</div>}
        {!geometry ? (
          <div className="empty" data-testid="chart-empty">
            {samples.length === 0
              ? 'No history yet — run the sampler (TUI open, or agents via `npm run demo`) and this chart fills in.'
              : 'Waiting for a second priced sample…'}
          </div>
        ) : (
          <svg
            viewBox={`0 0 ${W} ${H}`}
            className="chart-svg"
            role="img"
            aria-label="pool price chart with trade markers"
            data-testid="chart-svg"
          >
            {/* horizontal gridlines + y labels */}
            {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
              const y = PAD.top + frac * (H - PAD.top - PAD.bottom);
              const price = geometry.maxP - frac * (geometry.maxP - geometry.minP);
              return (
                <g key={frac}>
                  <line x1={PAD.left} x2={W - PAD.right} y1={y} y2={y} className="chart-grid" />
                  <text x={PAD.left - 6} y={y + 3} className="chart-axis" textAnchor="end">
                    {price.toPrecision(5)}
                  </text>
                </g>
              );
            })}
            {/* x labels: first / mid / last timestamps */}
            {[0, 0.5, 1].map((frac) => {
              const firstTs = geometry.points[0]!.sample.ts;
              const lastTs = geometry.points[geometry.points.length - 1]!.sample.ts;
              const ts = firstTs + frac * (lastTs - firstTs);
              const x = PAD.left + frac * (W - PAD.left - PAD.right);
              return (
                <text key={frac} x={x} y={H - 8} className="chart-axis" textAnchor={frac === 0 ? 'start' : frac === 1 ? 'end' : 'middle'}>
                  {fmtTs(ts)}
                </text>
              );
            })}
            {/* price line */}
            {path && <path d={path} className="chart-line" />}
            {/* trade markers */}
            {visibleTrades.map(({ trade, coords }, i) => (
              <g
                key={`${trade.ts}-${i}`}
                transform={`translate(${coords.x},${coords.y})`}
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
              >
                <circle r={hover === i ? 6 : 4} fill={TRADE_COLOR[trade.kind]} className="chart-marker" />
                {hover === i && (
                  <g>
                    <rect x={8} y={-30} width={190} height={38} rx={4} className="chart-tip-bg" />
                    <text x={14} y={-14} className="chart-tip">
                      {trade.agent} · {tradeLabel(trade)}
                    </text>
                    <text x={14} y={-1} className="chart-tip">
                      {fmtTs(trade.ts)} · px {trade.price.toFixed(6)}
                    </text>
                  </g>
                )}
              </g>
            ))}
          </svg>
        )}
        <div className="chart-legend">
          <span><i style={{ background: TRADE_COLOR.swap }} /> swap</span>
          <span><i style={{ background: TRADE_COLOR.addLiquidity }} /> add LP</span>
          <span><i style={{ background: TRADE_COLOR.removeLiquidity }} /> remove LP</span>
          <span><i style={{ background: TRADE_COLOR.faucet }} /> faucet/seed</span>
        </div>
      </section>

      <section className="card" data-testid="chart-trades-card">
        <div className="card-head">
          <h2>Recent trades</h2>
          <span className="badge badge-dim">{trades.length}</span>
        </div>
        {trades.length === 0 ? (
          <div className="empty">No trades recorded yet.</div>
        ) : (
          <table className="trades-table" data-testid="trades-table">
            <thead>
              <tr>
                <th>time</th>
                <th>agent</th>
                <th>action</th>
                <th>amount</th>
                <th>price</th>
              </tr>
            </thead>
            <tbody>
              {trades
                .slice()
                .reverse()
                .slice(0, 30)
                .map((trade, i) => (
                  <tr key={`${trade.ts}-${i}`}>
                    <td>{fmtTs(trade.ts)}</td>
                    <td>{trade.agent}</td>
                    <td>{tradeLabel(trade)}</td>
                    <td>
                      {trade.kind === 'swap'
                        ? `${trade.amountIn ?? '—'} → ${trade.amountOut ?? '—'}`
                        : trade.lp
                          ? `lp ${trade.lp}`
                          : '—'}
                    </td>
                    <td>{trade.price.toFixed(6)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
