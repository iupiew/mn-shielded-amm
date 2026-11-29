/** Chart-tab data: polls the JSONL history served by the vite dev plugin. */

import { useCallback, useEffect, useRef, useState } from 'react';
import { historyUrl } from './config';
import {
  type PoolSample,
  type TradeEvent,
  parsePoolSamples,
  parseTradeEvents,
} from 'mn-amm-api/dist/api/src/amm/history-core.js';

export interface HistoryFeed {
  readonly samples: readonly PoolSample[];
  readonly trades: readonly TradeEvent[];
  readonly updatedAt: Date | null;
  readonly error: string | null;
}

const EMPTY: HistoryFeed = { samples: [], trades: [], updatedAt: null, error: null };

async function fetchText(url: string, signal: AbortSignal): Promise<string | null> {
  const response = await fetch(url, { signal });
  if (!response.ok) return null; // 404 = no history written yet
  return await response.text();
}

/**
 * Polls `/history/pool.jsonl` + `/history/trades.jsonl` (vite dev middleware,
 * see vite.config.ts). Files may not exist yet (no sampler running) — that's
 * an empty chart, not an error.
 */
export function useHistoryFeed(pollMs = 2000): HistoryFeed {
  const [feed, setFeed] = useState<HistoryFeed>(EMPTY);
  const activeRef = useRef(true);

  const load = useCallback(async (signal: AbortSignal) => {
    try {
      const [poolText, tradesText] = await Promise.all([
        fetchText(historyUrl('history/pool.jsonl'), signal),
        fetchText(historyUrl('history/trades.jsonl'), signal),
      ]);
      if (signal.aborted) return;
      setFeed({
        samples: poolText ? parsePoolSamples(poolText) : [],
        trades: tradesText ? parseTradeEvents(tradesText) : [],
        updatedAt: new Date(),
        error: null,
      });
    } catch (error) {
      if (signal.aborted) return;
      setFeed((prev) => ({ ...prev, error: String(error) }));
    }
  }, []);

  useEffect(() => {
    activeRef.current = true;
    const controller = new AbortController();
    const timer = setInterval(() => {
      if (activeRef.current) void load(controller.signal);
    }, pollMs);
    void load(controller.signal);
    return () => {
      activeRef.current = false;
      controller.abort();
      clearInterval(timer);
    };
  }, [load, pollMs]);

  return feed;
}
