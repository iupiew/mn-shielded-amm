import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * `mn-amm agent status` enrichment: live.json entries + latest net worth per
 * agents/<id>.jsonl. Chain-free — only fs + the spawned CLI process.
 */

const cli = new URL('../src/cli.ts', import.meta.url).pathname;
const historyDir = mkdtempSync(join(tmpdir(), 'mn-amm-status-'));

function statusJson(): Record<string, unknown> & { ok: boolean } {
  // Spawning the CLI loads the api workspace (wasm module init) — generous
  // timeout so a cold, contended box doesn't flake.
  const out = execFileSync(process.execPath, [cli, 'agent', 'status', '--json'], {
    encoding: 'utf8',
    timeout: 20_000,
    env: { ...process.env, AMM_HISTORY_DIR: historyDir },
  });
  return JSON.parse(out);
}

afterAll(() => {
  rmSync(historyDir, { recursive: true, force: true });
});

describe('agent status', () => {
  it('returns an empty session list when live.json is missing', () => {
    const payload = statusJson();
    expect(payload.ok).toBe(true);
    expect(payload.sessions).toEqual([]);
    expect(payload.path).toBe(join(historyDir, 'agents', 'live.json'));
  }, 30_000);

  it('joins live.json entries with the latest net-worth sample', () => {
    mkdirSync(join(historyDir, 'agents'), { recursive: true });
    writeFileSync(
      join(historyDir, 'agents', 'live.json'),
      `${JSON.stringify({
        updatedTs: 1,
        sessions: [
          { id: 'mm1', strategy: 'market-maker', label: 'market-maker', contract: 'ab'.repeat(32), startedTs: 't0', status: 'running', ticks: 3, swaps: 1 },
          { id: 'orphan', strategy: 'random', label: 'random', contract: 'cd'.repeat(32), startedTs: 't0', status: 'running' },
        ],
      })}\n`,
    );
    writeFileSync(
      join(historyDir, 'agents', 'mm1.jsonl'),
      [
        JSON.stringify({ ts: 1, worthA: 1000000, totalA: '500000', totalB: '500000', totalLp: '0', price: 1 }),
        'not-json-line',
        JSON.stringify({ ts: 2, worthA: 1100000, totalA: '550000', totalB: '550000', totalLp: '0', price: 1 }),
      ].join('\n'),
    );

    const payload = statusJson();
    const sessions = payload.sessions as Array<Record<string, unknown>>;
    expect(sessions).toHaveLength(2);

    const mm1 = sessions.find((s) => s.id === 'mm1')!;
    expect(mm1.status).toBe('running');
    expect(mm1.ticks).toBe(3);
    expect(mm1.firstWorthA).toBe(1000000);
    expect(mm1.lastWorthA).toBe(1100000);
    expect(mm1.pnlPct).toBeCloseTo(10);

    // No net-worth file → entry passes through without worth/pnl keys.
    const orphan = sessions.find((s) => s.id === 'orphan')!;
    expect(orphan.firstWorthA).toBeUndefined();
    expect(orphan.pnlPct).toBeUndefined();
  }, 30_000);
});
