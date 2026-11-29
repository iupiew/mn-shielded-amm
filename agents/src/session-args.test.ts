import { describe, expect, it } from 'vitest';
import { parseSessionArgs } from '../src/session-args.js';
import { STRATEGY_REGISTRY, strategyMeta } from '../src/strategies.js';

describe('parseSessionArgs', () => {
  it('parses a full flag set', () => {
    const args = parseSessionArgs([
      '--strategy', 'market-maker',
      '--id', 'mm1',
      '--capital', '250000',
      '--ticks', '8',
      '--tick-ms', '12000',
      '--contract', 'ab'.repeat(32),
      '--topup',
    ]);
    expect(args.strategy).toBe('market-maker');
    expect(args.id).toBe('mm1');
    expect(args.capital).toBe(250000n);
    // --capital is shorthand for both sides.
    expect(args.capitalA).toBe(250000n);
    expect(args.capitalB).toBe(250000n);
    expect(args.ticks).toBe(8);
    expect(args.tickMs).toBe(12000);
    expect(args.contract).toBe('ab'.repeat(32));
    expect(args.topup).toBe(true);
  });

  it('parses --name and --network alongside the id', () => {
    const args = parseSessionArgs(['--strategy', 'mm', '--id', 'alice', '--name', 'Alice', '--network', 'preprod']);
    expect(args.id).toBe('alice');
    expect(args.name).toBe('Alice');
    expect(args.network).toBe('preprod');
  });

  it('lets explicit capital-a/-b win over --capital per side', () => {
    const args = parseSessionArgs(['--strategy', 'mm', '--capital', '100', '--capital-b', '999']);
    expect(args.capitalA).toBe(100n);
    expect(args.capitalB).toBe(999n);
  });

  it('defaults topup to false and leaves optional values undefined', () => {
    const args = parseSessionArgs(['--strategy', 'random']);
    expect(args.topup).toBe(false);
    expect(args.id).toBeUndefined();
    expect(args.capital).toBeUndefined();
    expect(args.ticks).toBeUndefined();
  });

  it('rejects unknown flags', () => {
    expect(() => parseSessionArgs(['--nope'])).toThrow(/unknown flag: --nope/);
  });

  it('rejects a value flag with no value', () => {
    expect(() => parseSessionArgs(['--strategy'])).toThrow(/--strategy requires a value/);
    expect(() => parseSessionArgs(['--strategy', '--topup'])).toThrow(/--strategy requires a value/);
  });

  it('rejects a bare positional token', () => {
    expect(() => parseSessionArgs(['mm'])).toThrow(/unexpected argument: mm/);
  });
});

describe('strategy registry', () => {
  it('resolves by id and by agent slug', () => {
    expect(strategyMeta('market-maker')?.agentId).toBe('mm');
    expect(strategyMeta('mm')?.id).toBe('market-maker');
    expect(strategyMeta('mean-reversion')?.id).toBe('mean-reversion');
    expect(strategyMeta('random')?.id).toBe('random');
    expect(strategyMeta('does-not-exist')).toBeUndefined();
  });

  it('has unique ids and agent slugs, and positive default capital', () => {
    const ids = STRATEGY_REGISTRY.map((m) => m.id);
    const slugs = STRATEGY_REGISTRY.map((m) => m.agentId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const meta of STRATEGY_REGISTRY) {
      expect(meta.defaultCapitalA > 0n).toBe(true);
      expect(meta.defaultCapitalB > 0n).toBe(true);
      expect(meta.blurb.length).toBeGreaterThan(10);
      expect(meta.create().id).toBe(meta.id);
    }
  });
});
