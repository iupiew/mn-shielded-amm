/**
 * Pool price sampler + trade journal (node-only).
 *
 * Both append JSONL under a shared `history/` directory that the UI (via a
 * vite dev middleware), the TUI chart pane, and the agent runner all read:
 *
 *   history/pool.jsonl   `{ts, reserveA, reserveB, lpSupply}` — one line per
 *                        distinct pool state (bigint fields as decimal
 *                        strings, JSON-safe)
 *   history/trades.jsonl `{ts, agent, kind, side?, amountIn?, amountOut?,
 *                        lp?, price, txId?}` — one line per executed action
 *
 * Pure types/parsers live in `./history-core.js` (browser-safe); this module
 * adds the fs-backed classes and is not re-exported from the package index —
 * consumers deep-import `mn-amm-api/dist/api/src/amm/history.js`.
 *
 * Appends are line-atomic on Linux (O_APPEND, short lines); if several
 * processes sample concurrently each still writes valid JSONL — readers
 * tolerate out-of-order timestamps.
 * @module
 */

import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { type Observable, type Subscription } from 'rxjs';
import {
  type PoolSample,
  type TradeEvent,
  samplePrice,
  stateToSample,
} from './history-core.js';
import { type PoolState } from './types.js';

export * from './history-core.js';

export const DEFAULT_HISTORY_DIR = 'history';

/**
 * Minimal AMM surface the sampler needs — `AmmApi` satisfies it structurally,
 * and tests can pass a plain fake.
 */
export interface HistoryAmmSource {
  state$(): Observable<PoolState>;
  poolState(): Promise<PoolState>;
}

export interface PriceSamplerOptions {
  /** Output directory (relative to cwd unless absolute). Default `history`. */
  readonly dir?: string;
  /** Heartbeat re-read interval; state$ already pushes on-chain changes. */
  readonly pollMs?: number;
  /** Ring-buffer cap (also the max in-memory samples served to charts). */
  readonly ringSize?: number;
}

/**
 * Samples pool state into a ring buffer + `pool.jsonl`.
 *
 * Two feeds: `state$()` (indexer push, low latency) and a heartbeat
 * `poolState()` re-read (keeps the timeline alive while the pool is idle).
 * The ring records both feeds unconditionally; consecutive identical states
 * are deduped on disk so the file stays small.
 */
export class PriceSampler {
  private readonly ring: PoolSample[] = [];
  private readonly ringSize: number;
  private readonly pollMs: number;
  private readonly filePath: string;
  private sub?: Subscription;
  private timer?: ReturnType<typeof setInterval>;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly amm: HistoryAmmSource,
    private readonly opts: PriceSamplerOptions = {},
  ) {
    this.ringSize = opts.ringSize ?? 2000;
    this.pollMs = opts.pollMs ?? 30_000;
    this.filePath = join(opts.dir ?? DEFAULT_HISTORY_DIR, 'pool.jsonl');
  }

  start(): void {
    if (this.sub || this.timer) return;
    this.sub = this.amm.state$().subscribe({
      next: (state) => this.record(state),
      error: () => {
        this.sub = undefined; // push feed died; heartbeat keeps sampling
      },
    });
    this.timer = setInterval(() => {
      void this.amm.poolState().then(
        (state) => this.record(state),
        () => undefined, // heartbeat read failed; next tick retries
      );
    }, this.pollMs);
    this.timer.unref?.();
  }

  stop(): void {
    this.sub?.unsubscribe();
    this.sub = undefined;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Flush pending appends (call before process exit). */
  async flush(): Promise<void> {
    await this.writeQueue;
  }

  list(): readonly PoolSample[] {
    return this.ring;
  }

  latest(): PoolSample | null {
    return this.ring[this.ring.length - 1] ?? null;
  }

  /** Current chart price (B per A), null before the first distinct sample. */
  price(): number | null {
    const last = this.latest();
    return last ? samplePrice(last) : null;
  }

  private record(state: PoolState): void {
    const sample = stateToSample(state);
    const last = this.ring[this.ring.length - 1];
    const distinct = !last || last.reserveA !== sample.reserveA || last.reserveB !== sample.reserveB;
    // The ring advances on EVERY observation — deduping it starved the price
    // feed the strategies average over (a static pool produced a single entry
    // and the agents held "warming up" forever). The file stays deduped so a
    // quiet pool doesn't bloat pool.jsonl.
    this.ring.push(sample);
    if (this.ring.length > this.ringSize) this.ring.shift();
    if (distinct) {
      // Stamp coin colors (rarely distinct → written once) so chart consumers
      // can resolve token names without another network round-trip.
      const withColors = {
        ...sample,
        colorAHex: state.colorAHex,
        colorBHex: state.colorBHex,
      };
      this.enqueueAppend(JSON.stringify(withColors));
    }
  }

  private enqueueAppend(line: string): void {
    this.writeQueue = this.writeQueue.then(async () => {
      await mkdir(join(this.filePath, '..'), { recursive: true });
      await appendFile(this.filePath, `${line}\n`, 'utf8');
    });
  }
}

export interface TradeJournalOptions {
  /** Output directory (relative to cwd unless absolute). Default `history`. */
  readonly dir?: string;
  /** In-memory cap for `recent()`. */
  readonly ringSize?: number;
}

/**
 * Appends executed actions to `trades.jsonl` and keeps a newest-first ring
 * for on-screen activity feeds. One instance per process is the norm; a
 * shared `agent` label (or per-agent files) distinguishes concurrent writers.
 */
export class TradeJournal {
  private readonly ring: TradeEvent[] = [];
  private readonly ringSize: number;
  private readonly filePath: string;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(private readonly opts: TradeJournalOptions = {}) {
    this.ringSize = opts.ringSize ?? 500;
    this.filePath = join(opts.dir ?? DEFAULT_HISTORY_DIR, 'trades.jsonl');
  }

  async record(event: Omit<TradeEvent, 'ts'> & { ts?: number }): Promise<TradeEvent> {
    const full: TradeEvent = { ...event, ts: event.ts ?? Date.now() };
    this.ring.unshift(full);
    if (this.ring.length > this.ringSize) this.ring.pop();
    this.writeQueue = this.writeQueue.then(async () => {
      await mkdir(join(this.filePath, '..'), { recursive: true });
      await appendFile(this.filePath, `${JSON.stringify(full)}\n`, 'utf8');
    });
    return full;
  }

  /** Flush pending appends (call before process exit). */
  async flush(): Promise<void> {
    await this.writeQueue;
  }

  /** Newest-first. */
  recent(limit = 50): readonly TradeEvent[] {
    return this.ring.slice(0, limit);
  }

  file(): string {
    return this.filePath;
  }
}
