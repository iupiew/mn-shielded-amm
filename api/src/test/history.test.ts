import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Subject, firstValueFrom, of } from 'rxjs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PriceSampler,
  TradeJournal,
  buildCandles,
  buildPositionMarks,
  chooseBucketSec,
  parsePoolSamples,
  parseTradeEvents,
  samplePrice,
  stateToSample,
  type PoolSample,
  type TradeEvent,
} from '../amm/history.js';
import { type PoolState } from '../amm/types.js';

const poolState = (reserveA: bigint, reserveB: bigint, lpSupply = 0n): PoolState => ({
  reserveA,
  reserveB,
  seeded: reserveA > 0n && reserveB > 0n,
  colorAHex: 'aa'.repeat(32),
  colorBHex: 'bb'.repeat(32),
  colorLpHex: 'cc'.repeat(32),
  lpSupply,
});

describe('samplePrice / stateToSample', () => {
  it('computes B-per-A and converts bigints to decimal strings', () => {
    const sample = stateToSample(poolState(1_000_000n, 500_000n));
    expect(sample.reserveA).toBe('1000000');
    expect(sample.reserveB).toBe('500000');
    expect(samplePrice(sample)).toBeCloseTo(0.5);
  });

  it('returns null for an empty or malformed pool', () => {
    expect(samplePrice(stateToSample(poolState(0n, 500_000n)))).toBeNull();
    expect(samplePrice({ reserveA: 'x', reserveB: 'y' })).toBeNull();
  });
});

describe('JSONL parsers', () => {
  it('round-trips samples and skips a torn trailing line', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hist-'));
    try {
      const journal = new TradeJournal({ dir });
      await journal.record({ agent: 'test', kind: 'swap', side: 'AtoB', amountIn: '10', price: 0.5 });
      await journal.flush();
      const text = await readFile(join(dir, 'trades.jsonl'), 'utf8') + '{"ts":1,"agent":"x","k';
      const events = parseTradeEvents(text);
      expect(events).toHaveLength(1);
      expect(events[0]?.agent).toBe('test');
      expect(events[0]?.kind).toBe('swap');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('parses sample lines and ignores garbage', () => {
    const text = [
      JSON.stringify({ ts: 1, reserveA: '1', reserveB: '2', lpSupply: '0' }),
      'not json',
      '',
      '{"ts":"bad"}',
    ].join('\n');
    expect(parsePoolSamples(text)).toHaveLength(1);
  });
});

describe('TradeJournal', () => {
  it('keeps a newest-first ring and writes JSONL', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hist-'));
    try {
      const journal = new TradeJournal({ dir, ringSize: 2 });
      await journal.record({ agent: 'a', kind: 'faucet', price: 1 });
      await journal.record({ agent: 'a', kind: 'seed', price: 1 });
      await journal.record({ agent: 'a', kind: 'swap', side: 'BtoA', price: 1 });
      await journal.flush();
      const recent = journal.recent();
      expect(recent).toHaveLength(2);
      expect(recent[0]?.kind).toBe('swap');
      const events = parseTradeEvents(await readFile(join(dir, 'trades.jsonl'), 'utf8'));
      expect(events).toHaveLength(3);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('PriceSampler', () => {
  const temps: string[] = [];
  afterEach(async () => {
    await Promise.all(temps.splice(0).map((d) => rm(d, { recursive: true, force: true })));
  });

  it('samples push updates, dedupes identical states, caps the ring', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hist-'));
    temps.push(dir);
    const subject = new Subject<PoolState>();
    const sampler = new PriceSampler(
      { state$: () => subject.asObservable(), poolState: () => Promise.resolve(poolState(0n, 0n)) },
      { dir, ringSize: 3 },
    );
    sampler.start();
    subject.next(poolState(1_000_000n, 1_000_000n));
    subject.next(poolState(1_000_000n, 1_000_000n)); // deduped
    subject.next(poolState(1_000_000n, 900_000n));
    subject.next(poolState(800_000n, 900_000n));
    subject.next(poolState(700_000n, 900_000n));
    sampler.stop();
    expect(sampler.list()).toHaveLength(3); // ring cap
    expect(sampler.price()).toBeCloseTo(900_000 / 700_000);
    await sampler.flush();
    const written = parsePoolSamples(await readFile(join(dir, 'pool.jsonl'), 'utf8'));
    expect(written).toHaveLength(4); // all distinct states landed on disk
  });

  it('heartbeat poll samples when the push feed is silent', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hist-'));
    temps.push(dir);
    let polled: PoolState = poolState(2_000_000n, 1_000_000n);
    const sampler = new PriceSampler(
      // push feed that never emits
      { state$: () => new Subject<PoolState>().asObservable(), poolState: () => Promise.resolve(polled) },
      { dir, pollMs: 20 },
    );
    sampler.start();
    await new Promise((r) => setTimeout(r, 30));
    polled = poolState(2_000_000n, 800_000n);
    await new Promise((r) => setTimeout(r, 40));
    sampler.stop();
    expect(sampler.list().length).toBeGreaterThanOrEqual(2);
    await sampler.flush();
    expect(parsePoolSamples(await readFile(join(dir, 'pool.jsonl'), 'utf8')).length).toBeGreaterThanOrEqual(2);
  });

  it('keeps the ring alive across identical heartbeats while the file stays deduped', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hist-'));
    temps.push(dir);
    const sampler = new PriceSampler(
      { state$: () => new Subject<PoolState>().asObservable(), poolState: () => Promise.resolve(poolState(1_000_000n, 1_000_000n)) },
      { dir, pollMs: 15 },
    );
    sampler.start();
    await new Promise((r) => setTimeout(r, 100));
    sampler.stop();
    // The old dedupe returned before ring.push, so a static pool produced a
    // single feed entry and strategy averages never left "warming up".
    expect(sampler.list().length).toBeGreaterThanOrEqual(2);
    await sampler.flush();
    expect(parsePoolSamples(await readFile(join(dir, 'pool.jsonl'), 'utf8'))).toHaveLength(1);
  });

  it('firstValueFrom-style contract: history source shape matches AmmApi methods', () => {
    // structural guard: a minimal object with our two methods type-checks
    const source = { state$: () => of(poolState(1n, 1n)), poolState: () => Promise.resolve(poolState(1n, 1n)) };
    const sampler = new PriceSampler(source, { dir: tmpdir() });
    expect(typeof sampler.start).toBe('function');
    void firstValueFrom(source.state$());
  });
});

describe('buildCandles', () => {
  const sample = (ts: number, a: number, b: number): PoolSample => ({
    ts,
    reserveA: String(a),
    reserveB: String(b),
    lpSupply: '0',
  });

  it('buckets samples into OHLC with unix-second bucket starts', () => {
    const base = 1_700_000_040_000; // aligned to a 60 s bucket
    const candles = buildCandles(
      [
        sample(base + 1_000, 1_000, 2_000), // price 2 → open
        sample(base + 2_000, 1_000, 3_000), // price 3 → high/close
        sample(base + 3_000, 1_000, 1_500), // price 1.5 → low/close
        sample(base + 61_000, 1_000, 2_500), // next bucket → separate candle
      ],
      60,
    );
    expect(candles).toHaveLength(2);
    expect(candles[0]).toEqual({
      time: base / 1000,
      open: 2,
      high: 3,
      low: 1.5,
      close: 1.5,
      count: 3,
    });
    expect(candles[1]!.time).toBe(base / 1000 + 60);
    expect(candles[1]!.open).toBe(2.5);
  });

  it('skips unpriced samples and tolerates out-of-order input', () => {
    const base = 1_700_000_060_000;
    const candles = buildCandles(
      [sample(base + 5_000, 1_000, 3_000), sample(base, 0, 3_000), sample(base + 1_000, 1_000, 1_000)],
      60,
    );
    expect(candles).toHaveLength(1);
    expect(candles[0]!.open).toBe(1);
    expect(candles[0]!.high).toBe(3);
    expect(candles[0]!.close).toBe(3);
    expect(candles[0]!.count).toBe(2);
  });

  it('rejects a non-positive bucket', () => {
    expect(() => buildCandles([], 0)).toThrow(/bucketSec/);
  });
});

describe('buildPositionMarks', () => {
  const swap = (ts: number, agent: string, side: 'AtoB' | 'BtoA', price = 2, amountIn = '100'): TradeEvent => ({
    ts,
    agent,
    kind: 'swap',
    side,
    amountIn,
    amountOut: '100',
    price,
  });

  it('first swap is an entry; an opposite-side swap exits the oldest leg', () => {
    const marks = buildPositionMarks([
      swap(1_000, 'alice', 'AtoB', 2.1),
      swap(2_000, 'alice', 'BtoA', 2.4),
    ]);
    expect(marks.map((m) => m.leg)).toEqual(['entry', 'exit']);
    expect(marks[1]!.price).toBe(2.4);
  });

  it('FIFO: an exit closes the oldest open leg, same-side swaps stack as entries', () => {
    const marks = buildPositionMarks([
      swap(1_000, 'alice', 'AtoB', 2.0),
      swap(2_000, 'alice', 'AtoB', 2.1),
      swap(3_000, 'alice', 'BtoA', 2.2),
      swap(4_000, 'alice', 'BtoA', 2.3), // oldest open is still AtoB → exit
      swap(5_000, 'alice', 'BtoA', 2.4), // queue empty → new entry
    ]);
    expect(marks.map((m) => [m.leg, m.swapSide])).toEqual([
      ['entry', 'AtoB'],
      ['entry', 'AtoB'],
      ['exit', 'BtoA'],
      ['exit', 'BtoA'],
      ['entry', 'BtoA'],
    ]);
  });

  it('keeps queues per agent and ignores non-swap/unpriced trades', () => {
    const marks = buildPositionMarks([
      swap(1_000, 'alice', 'AtoB'),
      swap(2_000, 'bob', 'BtoA'),
      { ts: 3_000, agent: 'alice', kind: 'faucet', price: 2 },
      { ts: 4_000, agent: 'alice', kind: 'swap', side: 'BtoA', amountIn: 'x', price: Number.NaN },
      swap(5_000, 'bob', 'AtoB'),
      swap(6_000, 'alice', 'BtoA'),
    ]);
    expect(marks.map((m) => [m.agent, m.leg])).toEqual([
      ['alice', 'entry'],
      ['bob', 'entry'],
      ['bob', 'exit'],
      ['alice', 'exit'],
    ]);
  });

  it('converts time to unix seconds', () => {
    const marks = buildPositionMarks([swap(1_700_000_000_500, 'alice', 'AtoB')]);
    expect(marks[0]!.time).toBe(1_700_000_000);
  });
});

describe('chooseBucketSec', () => {
  it('picks the smallest nice bucket that fits the target count', () => {
    expect(chooseBucketSec(300, 240)).toBe(10); // 5 min span
    expect(chooseBucketSec(3_600, 240)).toBe(30); // 1 h → 15 s needed → 30
    expect(chooseBucketSec(24 * 3_600, 240)).toBe(600); // 24 h → 360 s needed → 600
    expect(chooseBucketSec(30 * 24 * 3_600, 240)).toBe(21600); // 30 d → 3 h buckets
  });
});
