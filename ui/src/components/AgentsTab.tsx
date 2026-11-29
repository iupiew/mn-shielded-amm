import { useEffect, useMemo, useRef } from 'react';
import {
  AreaSeries,
  ColorType,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts';
import { truncHex } from '../lib/format';
import { type AgentFeed, type LiveSession, type NetWorthSample, useAgentFeed } from '../lib/agent-data';

/** Sky-on-black palette — mirrors the :root tokens (canvas can't read CSS vars). */
const PALETTE = {
  bg: '#000000',
  line: '#1e293b',
  text: '#94a3b8',
  accent: '#38bdf8',
  green: '#34d399',
  red: '#f87171',
  gray: '#64748b',
};

function fmtTs(tsMs: number): string {
  return new Date(tsMs).toLocaleTimeString();
}

function fmtWorth(worth: number): string {
  return worth.toLocaleString(undefined, { maximumFractionDigits: 0 });
}

function fmtPct(pct: number | undefined): string {
  if (pct === undefined || !Number.isFinite(pct)) return '—';
  const sign = pct >= 0 ? '+' : '';
  return `${sign}${pct.toFixed(2)}%`;
}

function pnlColor(pct: number | undefined): string {
  if (pct === undefined || !Number.isFinite(pct) || pct === 0) return PALETTE.text;
  return pct > 0 ? PALETTE.green : PALETTE.red;
}

/** Net-worth samples → ascending, deduped area-series points (lib wants seconds). */
function buildWorthSeries(samples: readonly NetWorthSample[]): { time: UTCTimestamp; value: number }[] {
  const byTime = new Map<number, number>();
  for (const sample of samples) byTime.set(Math.floor(sample.ts / 1000), sample.worthA);
  return [...byTime.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([timeSec, value]) => ({ time: timeSec as UTCTimestamp, value }));
}

/** One agent's live card: net-worth area chart + counters + last decision. */
function AgentCard({ session, samples }: { session: LiveSession; samples: readonly NetWorthSample[] }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Area'> | null>(null);

  const seriesData = useMemo(() => buildWorthSeries(samples), [samples]);
  const hasChart = seriesData.length >= 2;

  const first = samples[0];
  const last = samples[samples.length - 1];
  const pnlPct =
    first && last && first.worthA > 0 ? ((last.worthA / first.worthA) - 1) * 100 : undefined;
  const line = pnlPct !== undefined && pnlPct < 0 ? PALETTE.red : PALETTE.green;

  // Create the chart once the plot container mounts (conditional — the feed
  // starts empty, same pattern as ChartTab: guard on hasChart, not the ref).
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
      crosshair: { vertLine: { visible: false }, horzLine: { visible: false } },
    });
    const series = chart.addSeries(AreaSeries, {
      lineColor: line,
      lineWidth: 2,
      topColor: 'rgba(52, 211, 153, 0.22)',
      bottomColor: 'rgba(52, 211, 153, 0.02)',
      priceFormat: { type: 'price', precision: 0, minMove: 1 },
    });
    chartRef.current = chart;
    seriesRef.current = series;
    return () => {
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasChart]);

  useEffect(() => {
    const series = seriesRef.current;
    const chart = chartRef.current;
    if (!series || !chart || seriesData.length === 0) return;
    series.setData(seriesData);
    chart.timeScale().fitContent();
  }, [seriesData]);

  return (
    <section className="card agent-card" data-testid={`agent-card-${session.id}`}>
      <div className="card-head">
        <h2>
          <span className="agent-id" data-testid={`agent-name-${session.id}`}>
            {session.name ?? session.id}
          </span>
          <span className="agent-strategy"> {session.label}</span>
        </h2>
        <div className="badges">
          <span className={`agent-pill agent-pill-${session.status}`} data-testid={`agent-status-${session.id}`}>
            {session.status}
          </span>
          <span className="badge badge-dim">{truncHex(session.contract, 6, 4)}</span>
        </div>
      </div>

      {hasChart ? (
        <div className="agent-plot" ref={containerRef} data-testid={`agent-worth-${session.id}`} />
      ) : (
        <div className="empty">
          {samples.length === 0 ? 'Waiting for the first net-worth sample…' : 'Waiting for a second sample…'}
        </div>
      )}

      <div className="agent-stats" data-testid={`agent-stats-${session.id}`}>
        <div className="agent-stat">
          <span className="agent-stat-label">net worth (A)</span>
          <span className="agent-stat-value tabular-nums">{last ? fmtWorth(last.worthA) : '—'}</span>
        </div>
        <div className="agent-stat">
          <span className="agent-stat-label">pnl</span>
          <span className="agent-stat-value tabular-nums" style={{ color: pnlColor(pnlPct) }} data-testid={`agent-pnl-${session.id}`}>
            {fmtPct(pnlPct)}
          </span>
        </div>
        <div className="agent-stat">
          <span className="agent-stat-label">ticks</span>
          <span className="agent-stat-value tabular-nums">{session.ticks ?? 0}</span>
        </div>
        <div className="agent-stat">
          <span className="agent-stat-label">swaps</span>
          <span className="agent-stat-value tabular-nums">{session.swaps ?? 0}</span>
        </div>
        <div className="agent-stat">
          <span className="agent-stat-label">faucets</span>
          <span className="agent-stat-value tabular-nums">{session.faucets ?? 0}</span>
        </div>
        <div className="agent-stat">
          <span className="agent-stat-label">errors</span>
          <span className="agent-stat-value tabular-nums">{session.errors ?? 0}</span>
        </div>
      </div>

      {session.lastDecision && (
        <div className="agent-decision" data-testid={`agent-decision-${session.id}`}>
          <span className="agent-decision-kind">{session.lastDecision.kind}</span>
          <span className="agent-decision-reason">{session.lastDecision.reason}</span>
          <span className="agent-decision-ts">{fmtTs(session.lastDecision.ts)}</span>
        </div>
      )}
    </section>
  );
}

/** Agents tab: live session cards + the end-of-run results table. */
export function AgentsTab() {
  const feed: AgentFeed = useAgentFeed();

  return (
    <div className="agents-layout" data-testid="agents-tab">
      <section className="card span-2">
        <div className="card-head">
          <h2>Agent sessions</h2>
          <div className="badges">
            <span className="badge badge-dim" data-testid="agents-count">
              {feed.sessions.length} session{feed.sessions.length === 1 ? '' : 's'}
            </span>
            {feed.updatedAt && <span className="badge badge-dim">{feed.updatedAt.toLocaleTimeString()}</span>}
          </div>
        </div>
        {feed.error && <div className="banner banner-error">agent feed: {feed.error}</div>}
        {feed.sessions.length === 0 ? (
          <div className="empty" data-testid="agents-empty">
            No agent sessions yet — start one with{' '}
            <code>mn-amm agent run --strategy market-maker</code>, or run the full demo via{' '}
            <code>pnpm demo:agents</code>.
          </div>
        ) : (
          <div className="agents-grid">
            {feed.sessions.map((session) => (
              <AgentCard key={session.id} session={session} samples={feed.worthByAgent[session.id] ?? []} />
            ))}
          </div>
        )}
      </section>

      {feed.results && (
        <section className="card span-2">
          <div className="card-head">
            <h2>Run results</h2>
            <span className="badge badge-dim">{new Date(feed.results.ts).toLocaleTimeString()}</span>
          </div>
          <table className="trades-table" data-testid="agent-results-table">
            <thead>
              <tr>
                <th>agent</th>
                <th>strategy</th>
                <th>ticks</th>
                <th>swaps</th>
                <th>faucets</th>
                <th>errors</th>
                <th>start (A)</th>
                <th>end (A)</th>
                <th>pnl</th>
                <th>vs random</th>
              </tr>
            </thead>
            <tbody>
              {feed.results.agents.map((row) => (
                <tr key={row.id}>
                  <td>{row.id}</td>
                  <td>{row.strategy}</td>
                  <td className="tabular-nums">{row.ticks}</td>
                  <td className="tabular-nums">{row.swaps}</td>
                  <td className="tabular-nums">{row.faucets}</td>
                  <td className="tabular-nums">{row.errors}</td>
                  <td className="tabular-nums">{fmtWorth(row.startWorthA)}</td>
                  <td className="tabular-nums">{fmtWorth(row.endWorthA)}</td>
                  <td className="tabular-nums" style={{ color: pnlColor(row.pnlPct) }}>
                    {fmtPct(row.pnlPct)}
                  </td>
                  <td className="tabular-nums" style={{ color: pnlColor(row.vsBaseline ?? undefined) }}>
                    {fmtPct(row.vsBaseline ?? undefined)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
