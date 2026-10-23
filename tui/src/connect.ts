/**
 * TUI connection wiring — mirrors cli.ts: resolve the contract from
 * --contract / --pool / AMM_CONTRACT / the preprod default, then connect
 * through the same createPreprodAmm the CLI uses (serve :9933, agent seed,
 * file vault, policy from AMM_POLICY_FILE, Blockfrost from repo .env).
 * @module
 */

import type { ContractAddress } from '@midnight-ntwrk/midnight-js-protocol/compact-runtime';
import type { PreprodAmm } from 'mn-amm-api/dist/api/src/amm/preprod.js';

type PreprodModule = typeof import('mn-amm-api/dist/api/src/amm/preprod.js');

export interface TuiArgs {
  readonly help: boolean;
  readonly demo: boolean;
  readonly contract?: string;
  readonly pool?: string;
}

/** Endpoints shown on the status line (raw env, no secrets). */
export const STATUS = {
  serve: process.env.AMM_SERVE_URL ?? 'ws://127.0.0.1:9933',
  prove: process.env.AMM_PROOF_SERVER ?? 'hosted api-preprod.1am.xyz',
  balance: process.env.AMM_BALANCE_SERVER ?? process.env.AMM_PROOF_SERVER ?? 'same as prove',
  wallet: process.env.AMM_WALLET ?? 'mn-amm-agent',
};

export const HELP = `mn-amm-tui — terminal UI for the shielded AMM (preprod)

usage: mn-amm-tui [--demo] [--pool <name>] [--contract <64-hex>] [--help]

  --demo              offline simulated pool (no node/wallet/prover)
  --pool <name>       pool from the registry (e.g. preprod-open)
  --contract <hex>    explicit deployed contract address
  (neither)           AMM_CONTRACT env, else the preprod default pool

env (same names as the CLI):
  AMM_SERVE_URL       agent wallet serve   (default ws://127.0.0.1:9933)
  AMM_PROOF_SERVER    local prove endpoint  (default hosted ProofStation)
  AMM_BALANCE_SERVER  balance-only sponsor  (default: AMM_PROOF_SERVER)
  AMM_POLICY_FILE     policy guard file     (absent = permissive)
  AMM_WALLET          wallet name display   (default mn-amm-agent)

keys: d/s/l/m/c/a/e or tab switch panes · r refresh · enter confirm · q quit
      swap: digits amount · left/right direction · up/down ×10 · g slippage
      logs: 0/1/2 level filter · j/k scroll · f follow
`;

/** Minimal argv parser: --flag, --flag value, --flag=value. */
export function parseArgs(argv: readonly string[]): TuiArgs {
  let help = false;
  let demo = false;
  let contract: string | undefined;
  let pool: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const eq = arg.indexOf('=');
    const key = eq >= 0 ? arg.slice(0, eq) : arg;
    const inline = eq >= 0 ? arg.slice(eq + 1) : undefined;
    const next = (): string => {
      const value = inline ?? argv[++i];
      if (value === undefined) throw new Error(`${key} requires a value`);
      return value;
    };
    switch (key) {
      case '--help':
      case '-h':
        help = true;
        break;
      case '--demo':
        demo = true;
        break;
      case '--contract':
        contract = next();
        break;
      case '--pool':
        pool = next();
        break;
      default:
        throw new Error(`unknown argument: ${arg} (try --help)`);
    }
  }
  return { help, demo, contract, pool };
}

function requireHex64(value: string, what: string): string {
  const clean = value.trim().replace(/^0x/i, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(clean)) throw new Error(`${what} must be 64 hex chars, got: ${value}`);
  return clean;
}

/** Load the api build with an actionable message (same rule as cli.ts). */
export async function loadPreprod(): Promise<PreprodModule> {
  try {
    return await import('mn-amm-api/dist/api/src/amm/preprod.js');
  } catch (cause) {
    throw new Error(`cannot load api build (run: pnpm --filter mn-amm-api run build): ${cause instanceof Error ? cause.message : String(cause)}`);
  }
}

/** Resolve the target contract: --contract > --pool > AMM_CONTRACT > preprod default. */
export async function resolveContract(args: TuiArgs, mod: PreprodModule): Promise<{ contract: string; poolName?: string }> {
  if (args.contract) return { contract: requireHex64(args.contract, '--contract') };
  if (args.pool) {
    try {
      const { resolvePool } = await import('mn-amm-api/dist/api/src/amm/registry.js');
      return { contract: requireHex64(resolvePool(args.pool).contract, `pool "${args.pool}" contract`), poolName: args.pool };
    } catch (cause) {
      throw new Error(cause instanceof Error ? cause.message : String(cause));
    }
  }
  const fromEnv = process.env.AMM_CONTRACT;
  if (fromEnv) return { contract: requireHex64(fromEnv, 'AMM_CONTRACT') };
  return { contract: requireHex64(mod.DEFAULT_PREPROD_CONTRACT, 'default contract'), poolName: 'preprod-open' };
}

/** Connect through the shared preprod wiring. */
export async function connectTui(contract: string, mod: PreprodModule): Promise<PreprodAmm> {
  return mod.createPreprodAmm({ contractAddress: contract as ContractAddress });
}
