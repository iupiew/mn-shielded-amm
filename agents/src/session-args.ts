/**
 * Arg parsing for the `session` subcommand (behind `mn-amm agent run`).
 * Kept separate from index.ts so it's unit-testable — index.ts runs a
 * dispatch on import and would call process.exit from a test.
 * @module
 */

export interface SessionArgs {
  readonly strategy?: string;
  readonly id?: string;
  /** Display name for charts/dashboard (defaults to the id). */
  readonly name?: string;
  readonly network?: string;
  readonly capital?: bigint;
  readonly capitalA?: bigint;
  readonly capitalB?: bigint;
  readonly ticks?: number;
  readonly tickMs?: number;
  readonly contract?: string;
  readonly topup: boolean;
}

const VALUE_FLAGS = new Set([
  'strategy',
  'id',
  'name',
  'network',
  'capital',
  'capital-a',
  'capital-b',
  'ticks',
  'tick-ms',
  'contract',
]);
const BOOL_FLAGS = new Set(['topup']);

/**
 * Parse `session` argv: --strategy/--id/--name/--network/--capital/
 * --capital-a/--capital-b/--ticks/--tick-ms/--contract/--topup. Throws on
 * unknown flag or missing value.
 *
 * `--capital N` is shorthand for `--capital-a N --capital-b N`; an explicit
 * `--capital-a/-b` wins over `--capital` for that side.
 */
export function parseSessionArgs(argv: readonly string[]): SessionArgs {
  const raw: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (!token.startsWith('--')) throw new Error(`unexpected argument: ${token}`);
    const key = token.slice(2);
    if (VALUE_FLAGS.has(key)) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`--${key} requires a value`);
      raw[key] = value;
      i += 1;
    } else if (BOOL_FLAGS.has(key)) {
      raw[key] = true;
    } else {
      throw new Error(`unknown flag: --${key}`);
    }
  }

  const capital = typeof raw.capital === 'string' ? BigInt(raw.capital) : undefined;
  return {
    strategy: typeof raw.strategy === 'string' ? raw.strategy : undefined,
    id: typeof raw.id === 'string' ? raw.id : undefined,
    name: typeof raw.name === 'string' ? raw.name : undefined,
    network: typeof raw.network === 'string' ? raw.network : undefined,
    capital,
    capitalA: typeof raw['capital-a'] === 'string' ? BigInt(raw['capital-a']) : capital,
    capitalB: typeof raw['capital-b'] === 'string' ? BigInt(raw['capital-b']) : capital,
    ticks: typeof raw.ticks === 'string' ? Number(raw.ticks) : undefined,
    tickMs: typeof raw['tick-ms'] === 'string' ? Number(raw['tick-ms']) : undefined,
    contract: typeof raw.contract === 'string' ? raw.contract : undefined,
    topup: raw.topup === true,
  };
}
