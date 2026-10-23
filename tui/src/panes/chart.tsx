import type { JSX } from 'react';
import { useEffect, useState } from 'react';
import { Box, Text } from 'ink';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type PoolSample,
  type TradeEvent,
  parsePoolSamples,
  parseTradeEvents,
  samplePrice,
} from 'mn-amm-api/dist/api/src/amm/history-core.js';
import { fmtBig } from '../format.js';

/** History dir — same source of truth the UI chart tab reads (see api/src/amm/history.ts). */
const DEFAULT_HISTORY_DIR = process.env.AMM_HISTORY_DIR ?? 'history';
const POLL_MS = 2000;
const MAX_POINTS = 240; // ~4 minutes at the sampler's on-change cadence

export interface ChartPaneProps {
  readonly pool?: PoolStateLike;
  readonly historyDir?: string;
}

interface PoolStateLike {
  readonly reserveA: bigint;
  readonly reserveB: bigint;
}

interface ChartFeed {
  readonly samples: readonly PoolSample[];
  readonly trades: readonly TradeEvent[];
  readonly err?: string;
}

async function loadFeed(dir: string): Promise<ChartFeed> {
  const [poolText, tradesText] = await Promise.all([
    readFile(join(dir, 'pool.jsonl'), 'utf8').catch(() => null),
    readFile(join(dir, 'trades.jsonl'), 'utf8').catch(() => null),
  ]);
  return {
    samples: poolText ? parsePoolSamples(poolText) : [],
    trades: tradesText ? parseTradeEvents(tradesText) : [],
  };
}

// ── braille sparkline ────────────────────────────────────────────────────────
// Each braille cell is 2 dots wide × 4 dots tall (⠀⠁…⠿). We draw the
// min→max vertical span of the samples a cell covers, so thin lines stay
// visible in a low-resolution terminal.

const BRAILLE_DOTS: readonly number[] = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80];
const BRAILLE_BASE = 0x2800;

/** Render samples (oldest→newest) as a single braille line of `width` cells. */
export function brailleSpark(values: readonly number[], width: number): string {
  if (values.length === 0 || width <= 0) return '';
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return '';
  const span = max - min || 1;
  const out: string[] = [];
  for (let c = 0; c < width; c++) {
    const start = Math.floor((c * values.length) / width);
    const end = Math.max(start + 1, Math.floor(((c + 1) * values.length) / width));
    let lo = Number.POSITIVE_INFINITY;
    let hi = Number.NEGATIVE_INFINITY;
    for (let i = start; i < end && i < values.length; i++) {
      const v = values[i]!;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    if (!Number.isFinite(lo)) {
      out.push(' ');
      continue;
    }
    // Map to dot rows 0(top)..3(bottom).
    const rowOf = (v: number): number => rowsClamp(3 - Math.round(((v - min) / span) * 3));
    const rLo = rowOf(lo);
    const rHi = rowOf(hi);
    let bits = 0;
    for (let r = rLo; r <= rHi; r++) {
      // dot layout: col0 rows0-2 = bits0-2, col1 rows0-2 = bits3-5,
      // col0 row3 = bit6, col1 row3 = bit7
      bits |= r === 3 ? BRAILLE_DOTS[6]! : BRAILLE_DOTS[r]!; // column 0
      bits |= r === 3 ? BRAILLE_DOTS[7]! : BRAILLE_DOTS[r + 3]!; // column 1
    }
    out.push(String.fromCodePoint(BRAILLE_BASE + bits));
  }
  return out.join('');
}

function rowsClamp(r: number): number {
  return Math.min(3, Math.max(0, r));
}

function tradeLabel(t: TradeEvent): string {
  switch (t.kind) {
    case 'swap':
      return t.side === 'BtoA' ? 'swap B→A' : 'swap A→B';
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

/** Live chart: braille price sparkline + recent trades from the shared JSONL. */
export function ChartPane({ pool, historyDir = DEFAULT_HISTORY_DIR }: ChartPaneProps): JSX.Element {
  const [feed, setFeed] = useState<ChartFeed>({ samples: [], trades: [] });

  useEffect(() => {
    let alive = true;
    const tick = (): void => {
      void loadFeed(historyDir).then((next) => {
        if (alive) setFeed(next);
      });
    };
    tick();
    const timer = setInterval(tick, POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [historyDir]);

  const recent = feed.samples.slice(-MAX_POINTS);
  const values = recent.map((s) => samplePrice(s)).filter((p): p is number => p !== null);
  const first = values[0] ?? null;
  const last = values[values.length - 1] ?? null;
  const deltaPct = first !== null && last !== null && first > 0 ? ((last - first) / first) * 100 : null;
  const live = pool && pool.reserveA > 0n ? Number(pool.reserveB) / Number(pool.reserveA) : null;

  return (
    <Box flexDirection="column">
      <Box marginBottom={1}>
        <Text bold>Price chart · B per A</Text>
        <Text color="gray">  {feed.samples.length} samples · last 8 min of history</Text>
      </Box>
      {values.length < 2 ? (
        <Box flexDirection="column">
          <Text color="yellow">Not enough history yet — the sampler fills {historyDir}/pool.jsonl every few seconds.</Text>
          <Text color="gray">history comes from this TUI + the agent runner (npm run demo) · AMM_HISTORY_DIR overrides the path</Text>
        </Box>
      ) : (
        <Box flexDirection="column">
          <Box>
            <Text color="cyan" bold>{last?.toFixed(6)}</Text>
            {deltaPct !== null && (
              <Text color={deltaPct >= 0 ? 'green' : 'red'}>
                {'  '}{deltaPct >= 0 ? '▲' : '▼'} {Math.abs(deltaPct).toFixed(3)}%
              </Text>
            )}
            <Text color="gray">  min {Math.min(...values).toFixed(6)} · max {Math.max(...values).toFixed(6)}</Text>
            {live !== null && <Text color="gray">  · live {live.toFixed(6)}</Text>}
          </Box>
          <Box marginTop={1}>
            <Text color="cyan">{brailleSpark(values, 100)}</Text>
          </Box>
        </Box>
      )}
      <Box marginTop={1} flexDirection="column">
        <Text bold color="gray">Recent trades</Text>
        {feed.trades.length === 0 ? (
          <Text color="gray">  none recorded yet (history/trades.jsonl)</Text>
        ) : (
          feed.trades
            .slice()
            .reverse()
            .slice(0, 6)
            .map((t) => (
              <Text key={`${t.ts}-${t.agent}-${t.kind}`} color="gray">
                {'  '}{new Date(t.ts).toLocaleTimeString('en-GB')} · {t.agent} · {tradeLabel(t)}
                {t.amountIn !== undefined && t.amountOut !== undefined
                  ? ` ${fmtBig(BigInt(t.amountIn))}→${fmtBig(BigInt(t.amountOut))}`
                  : ''}
                {t.lp !== undefined ? ` lp ${fmtBig(BigInt(t.lp))}` : ''}
                {'  '}px {t.price.toFixed(6)}
              </Text>
            ))
        )}
      </Box>
    </Box>
  );
}
