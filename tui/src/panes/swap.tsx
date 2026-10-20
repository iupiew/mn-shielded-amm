import type { JSX } from 'react';
import { Box, Text } from 'ink';
import type { Quote } from 'mn-amm-api/dist/api/src/amm/types.js';
import { fmtBig } from '../format.js';

export interface SwapPaneProps {
  readonly side: 'AtoB' | 'BtoA';
  readonly amountStr: string;
  readonly slippageBps: number;
  readonly quote?: Quote;
  readonly quoteErr?: string;
  readonly paused?: boolean;
  readonly spendable?: boolean;
  readonly spendTotal?: bigint;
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

export function SwapPane({ side, amountStr, slippageBps, quote, quoteErr, paused, spendable, spendTotal }: SwapPaneProps): JSX.Element {
  const unit = side === 'AtoB' ? 'A' : 'B';
  const outUnit = side === 'AtoB' ? 'B' : 'A';
  const slipPct = `${(slippageBps / 100).toFixed(slipPctPrecision(slippageBps))}%`;
  return (
    <Box flexDirection="column">
      <Box marginBottom={1}>
        <Text bold>Swap</Text>
        {paused ? <Text color="red" bold>  POOL PAUSED — execution disabled</Text> : null}
      </Box>
      <Box marginBottom={1}>
        <Chip label="A → B" active={side === 'AtoB'} />
        <Chip label="B → A" active={side === 'BtoA'} />
        <Text color="gray">  (left/right)</Text>
      </Box>
      <Box>
        <Box width={16}>
          <Text color="gray">Amount in</Text>
        </Box>
        <Text bold color={amountStr ? 'white' : 'gray'}>
          {amountStr || 'type digits'}
        </Text>
        <Text color="gray"> {unit}</Text>
      </Box>
      <Box marginTop={1}>
        <Box width={16}>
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
        {quoteErr ? (
          <Text color="red">quote error: {quoteErr.slice(0, 110)}</Text>
        ) : quote ? (
          <>
            <Box>
              <Text>
                You receive (est.) <Text color="green" bold>{fmtBig(quote.amountOut)}</Text>
                <Text color="gray"> {outUnit}</Text>
              </Text>
            </Box>
            <Box>
              <Text color="gray">
                min. with slippage {slipPct}: <Text>{fmtBig(quote.minAmountOut)}</Text> · reserves{' '}
                {fmtBig(quote.reserveIn)} → {fmtBig(quote.reserveOut)}
              </Text>
            </Box>
            <Box>
              <Text color={spendable ? 'gray' : 'yellow'}>
                {spendable
                  ? `spendable ${unit} coins: ${fmtBig(spendTotal ?? 0n)} — enter to confirm`
                  : `insufficient ${unit} coins (have ${fmtBig(spendTotal ?? 0n)}) — mint on the Mint tab`}
              </Text>
            </Box>
          </>
        ) : (
          <Text color="gray">enter an amount for a live quote (0.3% fee included)</Text>
        )}
      </Box>
    </Box>
  );
}

function slipPctPrecision(bps: number): number {
  return bps % 10 === 0 ? 1 : 2;
}
