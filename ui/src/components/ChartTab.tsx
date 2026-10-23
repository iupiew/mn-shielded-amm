import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AreaSeries,
  ColorType,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { PoolSample, TradeEvent } from 'mn-amm-api/dist/api/src/amm/history-core.js';
import { samplePrice } from 'mn-amm-api/dist/api/src/amm/history-core.js';
import { useHistoryFeed } from '../lib/chart-data';

/** Sky-on-black palette — mirrors the :root tokens (canvas can't read CSS vars). */
const PALETTE = {
  bg: '#000000',
  line: '#1e293b',
  text: '#94a3b8',
  accent: '#38bdf8',
  green: '#34d399',
  amber: '#fbbf24',
  gray: '#64748b',
};

const TRADE_COLOR: Record<TradeEvent['kind'], string> = {
  swap: PALETTE.accent,
  addLiquidity: PALETTE.green,
  removeLiquidity: PALETTE.amber,
  faucet: PALETTE.gray,
  seed: PALETTE.gray,
};

function fmtTs(tsSec: number): string {
  return new Date(tsSec * 1000).toLocaleTimeString();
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

/**
 * Swap direction → marker arrow: an A→B swap sells A (price down), a B→A swap
 * buys A (price up).
 */
function swapDirection(trade: TradeEvent): 'up' | 'down' {
  return trade.side === 'BtoA' ? 'up' : 'down';
}

/** Priced samples → ascending, deduped area-series points (lib wants seconds). */
function buildSeriesData(samples: readonly PoolSample[]): { time: UTCTimestamp; value: number }[] {
  const byTime = new Map<number, number>();
  for (const sample of samples) {
    const price = samplePrice(sample);
    if (price === null) continue;
    byTime.set(Math.floor(sample.ts / 1000), price);
  }
  return [...byTime.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([timeSec, value]) => ({ time: timeSec as UTCTimestamp, value }));
}

/** Trades within the visible window → lightweight-charts markers (≤200). */
function buildMarkers(
  trades: readonly TradeEvent[],
  ts0Sec: number,
  ts1Sec: number,
): SeriesMarker<Time>[] {
  const markers: SeriesMarker<Time>[] = [];
  for (const trade of trades) {
    const timeSec = Math.floor(trade.ts / 1000);
    if (timeSec < ts0Sec || timeSec > ts1Sec) continue;
    const color = TRADE_COLOR[trade.kind];
    const marker: SeriesMarker<Time> =
      trade.kind === 'swap'
        ? {
            time: timeSec as UTCTimestamp,
            position: swapDirection(trade) === 'up' ? 'aboveBar' : 'belowBar',
            color,
            shape: swapDirection(trade) === 'up' ? 'arrowUp' : 'arrowDown',
            text: `${trade.agent} · ${tradeLabel(trade)}`,
          }
        : {
            time: timeSec as UTCTimestamp,
            position: trade.kind === 'addLiquidity' ? 'belowBar' : 'aboveBar',
            color,
            shape: 'circle',
            size: 1.2,
            text: `${trade.agent} · ${tradeLabel(trade)}`,
          };
    markers.push(marker);
    if (markers.length >= 200) break;
  }
  return markers;
}

/** Tooltip for whichever trade marker the crosshair is snapped to. */
interface Tip {
  readonly x: number;
  readonly y: number;
  readonly tsSec: number;
  readonly agent: string;
  readonly label: string;
  readonly price: number | null;
}

/** Chart tab: TradingView area price + trade markers + recent trades. */
export function ChartTab() {
  const { samples, trades, updatedAt, error } = useHistoryFeed();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Area'> | null>(null);
  const markersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const tradesRef = useRef<readonly TradeEvent[]>(trades);
  const [tip, setTip] = useState<Tip | null>(null);

  const seriesData = useMemo(() => buildSeriesData(samples), [samples]);
  const hasChart = seriesData.length >= 2;

  const latest = samples[samples.length - 1];
  const latestPrice = latest ? samplePrice(latest) : null;
  const first = samples[0];
  const priceDelta =
    latest && first && samplePrice(latest) !== null && samplePrice(first) !== null && samplePrice(first)! > 0
      ? (samplePrice(latest)! - samplePrice(first)!) / samplePrice(first)!
      : null;

  // Create the chart once the plot container is mounted. `hasChart` is in the
  // deps because the container is conditional: the feed starts empty, so the
  // first render shows the empty state and containerRef is still null.
  useEffect(() => {
    const container = containerRef.current;
    if (!hasChart || !container) return;

    const chart = createChart(container, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: PALETTE.bg },
        textColor: PALETTE.text,
        fontFamily: "ui-monospace, 'SF Mono', Menlo, monospace",
      },
      grid: {
        horzLines: { color: PALETTE.line },
        vertLines: { visible: false },
      },
      rightPriceScale: { borderColor: PALETTE.line },
      timeScale: { borderColor: PALETTE.line, timeVisible: true, secondsVisible: false },
      crosshair: {
        vertLine: { color: PALETTE.text, width: 1, style: 3, labelBackgroundColor: PALETTE.accent },
        horzLine: { visible: false },
      },
    });

    const series = chart.addSeries(AreaSeries, {
      lineColor: PALETTE.accent,
      lineWidth: 2,
      topColor: 'rgba(56, 189, 248, 0.28)',
      bottomColor: 'rgba(56, 189, 248, 0.02)',
      priceLineColor: PALETTE.accent,
      priceFormat: { type: 'price', precision: 6, minMove: 0.000001 },
    });

    chartRef.current = chart;
    seriesRef.current = series;
    markersRef.current = createSeriesMarkers(series, []);

    // Snap the tooltip to the nearest trade marker under the crosshair.
    chart.subscribeCrosshairMove((param) => {
      if (!param.point || !param.time) {
        setTip(null);
        return;
      }
      const timeSec = param.time as number;
      // Nearest trade within ~1 minute of the crosshair.
      let nearest: TradeEvent | null = null;
      let bestDt = Infinity;
      for (const trade of tradesRef.current) {
        const dt = Math.abs(Math.floor(trade.ts / 1000) - timeSec);
        if (dt < bestDt) {
          bestDt = dt;
          nearest = trade;
        }
      }
      if (!nearest || bestDt > 60) {
        setTip(null);
        return;
      }
      const value = param.seriesData.get(series) as { value?: number } | undefined;
      setTip({
        x: param.point.x,
        y: param.point.y,
        tsSec: Math.floor(nearest.ts / 1000),
        agent: nearest.agent,
        label: tradeLabel(nearest),
        price: typeof value?.value === 'number' ? value.value : nearest.price,
      });
    });

    return () => {
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      markersRef.current = null;
    };
    // Guard on hasChart (not the ref) so we bail cleanly on the first render
    // when the container isn't mounted yet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasChart]);

  // Keep the crosshair handler's trade lookup fresh without recreating the chart.
  useEffect(() => {
    tradesRef.current = trades;
  }, [trades]);

  // Push fresh data/markers into the existing chart.
  useEffect(() => {
    const series = seriesRef.current;
    const chart = chartRef.current;
    const markers = markersRef.current;
    if (!series || !chart || !markers || seriesData.length === 0) return;

    series.setData(seriesData);
    const ts0 = seriesData[0]!.time as number;
    const ts1 = seriesData[seriesData.length - 1]!.time as number;
    markers.setMarkers(buildMarkers(trades, ts0, ts1));
    chart.timeScale().fitContent();
  }, [seriesData, trades]);

  // Tooltip box anchored inside the plot, clamped to its edges.
  const tipStyle = useMemo(() => {
    if (!tip) return undefined;
    const w = containerRef.current?.clientWidth ?? 0;
    const h = containerRef.current?.clientHeight ?? 0;
    const left = Math.min(Math.max(tip.x + 12, 4), Math.max(w - 190, 4));
    const top = Math.min(Math.max(tip.y - 46, 4), Math.max(h - 70, 4));
    return { left, top };
  }, [tip]);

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
                  <span style={{ color: priceDelta >= 0 ? PALETTE.green : '#f87171', marginLeft: 6 }}>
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
        {!hasChart ? (
          <div className="empty" data-testid="chart-empty">
            {samples.length === 0
              ? 'No history yet — run the sampler (TUI open, or agents via `pnpm run demo`) and this chart fills in.'
              : 'Waiting for a second priced sample…'}
          </div>
        ) : (
          <div className="chart-plot" ref={containerRef} data-testid="chart-plot">
            {tip && tipStyle && (
              <div className="chart-tip-box" style={tipStyle} data-testid="chart-tooltip">
                <div className="tip-title">{fmtTs(tip.tsSec)}</div>
                <div>
                  {tip.agent} · {tip.label}
                </div>
                {tip.price !== null && <div className="tabular-nums">px {tip.price.toFixed(6)}</div>}
              </div>
            )}
          </div>
        )}
        <div className="chart-legend">
          <span><i style={{ background: TRADE_COLOR.swap }} /> swap</span>
          <span><i style={{ background: TRADE_COLOR.addLiquidity }} /> add LP</span>
          <span><i style={{ background: TRADE_COLOR.removeLiquidity }} /> remove LP</span>
          <span><i style={{ background: TRADE_COLOR.faucet }} /> faucet/seed</span>
          <span className="chart-attribution">
            <a href="https://www.tradingview.com" target="_blank" rel="noreferrer">
              Charts by TradingView
            </a>
          </span>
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
                    <td>{fmtTs(Math.floor(trade.ts / 1000))}</td>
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
