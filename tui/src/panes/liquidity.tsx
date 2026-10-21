import type { JSX } from 'react';
import { Box, Text } from 'ink';
import type { AddLiquidityQuote, PoolBalance, PoolState, RemoveLiquidityQuote } from 'mn-amm-api/dist/api/src/amm/types.js';
import { fmtBig, fmtPrice } from '../format.js';

export type LiquidityMode = 'add' | 'remove';

export interface LiquidityPaneProps {
  readonly mode: LiquidityMode;
  readonly amountStr: string;
  readonly slippageBps: number;
  readonly pool?: PoolState;
  readonly balance?: PoolBalance;
  readonly addQuote?: AddLiquidityQuote;
  readonly addErr?: string;
  readonly removeQuote?: RemoveLiquidityQuote;
  readonly removeErr?: string;
  readonly paused?: boolean;
}

function Chip({ label, active }: { label: string; active: boolean }): JSX.Element {
  return (
    <Box marginRight={1}>
      <Text bold={active} color={active ? 'cyan' : 'gray'}>
        {active ? `[${label}]` : ` ${label} `}
      </Text>
    </Box>
  );
}

/** TUI liquidity form: one digit field; add side auto-fills B at the pool ratio. */
export function LiquidityPane(props: LiquidityPaneProps): JSX.Element {
  const { mode, amountStr, slippageBps, pool, balance, addQuote, addErr, removeQuote, removeErr, paused } = props;
  const totalLp = balance?.totalLp ?? 0n;
  const seeded = pool?.seeded === true;
  // Auto-B for add: deposit A and the matching B at the current pool ratio.
  const autoB =
    pool && pool.seeded && pool.reserveA > 0n && /^\d{1,18}$/.test(amountStr)
      ? (BigInt(amountStr) * pool.reserveB) / pool.reserveA
      : null;

  return (
    <Box flexDirection="column">
      <Box marginBottom={1}>
        <Text bold>Liquidity</Text>
        {paused ? <Text color="red" bold>  POOL PAUSED — execution disabled</Text> : null}
      </Box>
      <Box marginBottom={1}>
        <Chip label="Add" active={mode === 'add'} />
        <Chip label="Remove" active={mode === 'remove'} />
        <Text color="gray">  (x toggles)</Text>
      </Box>
      {!seeded ? (
        <Box flexDirection="column">
          <Text color="yellow">Pool not seeded — mint and seed first (mint pane, m).</Text>
          <Text color="gray">faucet mints A+B to your wallet; seed via the CLI (mn-amm pools seed --execute).</Text>
        </Box>
      ) : (
        <>
          <Box>
            <Box width={18}>
              <Text color="gray">{mode === 'add' ? 'Amount A' : 'LP to burn'}</Text>
            </Box>
            <Text bold color={amountStr ? 'white' : 'gray'}>
              {amountStr || 'type digits'}
            </Text>
            <Text color="gray"> {mode === 'add' ? 'A' : 'LP'}</Text>
          </Box>
          {mode === 'add' && (
            <Box marginTop={1}>
              <Box width={18}>
                <Text color="gray">Amount B (auto)</Text>
              </Box>
              <Text color={autoB !== null ? 'white' : 'gray'}>
                {autoB !== null ? fmtBig(autoB) : '—'}
              </Text>
              <Text color="gray"> B · pool ratio {pool ? fmtPrice(pool.reserveA, pool.reserveB) : '—'}</Text>
            </Box>
          )}
          <Box marginTop={1}>
            <Box width={18}>
              <Text color="gray">Slippage</Text>
            </Box>
            <Box>
              <Chip label="0.1%" active={slippageBps === 10} />
              <Chip label="0.5%" active={slippageBps === 50} />
              <Chip label="1%" active={slippageBps === 100} />
              <Text color="gray">(g)</Text>
            </Box>
          </Box>
          <Box flexDirection="column" marginTop={1} paddingX={1}>
            {mode === 'add' ? (
              addErr ? (
                <Text color="red">quote error: {addErr.slice(0, 110)}</Text>
              ) : addQuote ? (
                <>
                  <Box>
                    <Text>
                      LP to receive (est.) <Text color="green" bold>{fmtBig(addQuote.lpOut)}</Text>
                      <Text color="gray"> · min {fmtBig(addQuote.minLpOut)}</Text>
                    </Text>
                  </Box>
                  <Box>
                    <Text color="gray">
                      deposits at pool ratio · reserves {fmtBig(addQuote.reserveA)} A / {fmtBig(addQuote.reserveB)} B
                    </Text>
                  </Box>
                  <Box>
                    <Text color="gray">
                      you hold A {fmtBig(balance?.totalA ?? 0n)} · B {fmtBig(balance?.totalB ?? 0n)} · LP {fmtBig(totalLp)} — enter to confirm
                    </Text>
                  </Box>
                </>
              ) : (
                <Text color="gray">enter an amount for a live quote (B is matched at the pool ratio)</Text>
              )
            ) : removeErr ? (
              <Text color="red">quote error: {removeErr.slice(0, 110)}</Text>
            ) : removeQuote ? (
              <>
                <Box>
                  <Text>
                    You receive (est.) <Text color="green" bold>{fmtBig(removeQuote.aOut)} A + {fmtBig(removeQuote.bOut)} B</Text>
                  </Text>
                </Box>
                <Box>
                  <Text color="gray">
                    min {fmtBig(removeQuote.minA)} A / {fmtBig(removeQuote.minB)} B · share{' '}
                    {((Number(removeQuote.lpAmount) / Number(removeQuote.lpSupply || 1n)) * 100).toFixed(3)}%
                  </Text>
                </Box>
                <Box>
                  <Text color="gray">you hold LP {fmtBig(totalLp)} — enter to confirm</Text>
                </Box>
              </>
            ) : (
              <Text color="gray">enter an LP amount for a live quote (proportional slice of both reserves)</Text>
            )}
          </Box>
        </>
      )}
    </Box>
  );
}
