import type { JSX } from 'react';
import { Box, Text } from 'ink';
import { fmtBig } from '../format.js';

export interface MintPaneProps {
  readonly amountStr: string;
  readonly paused?: boolean;
  readonly seeded?: boolean;
}

export function MintPane({ amountStr, paused, seeded }: MintPaneProps): JSX.Element {
  return (
    <Box flexDirection="column">
      <Box marginBottom={1}>
        <Text bold>Mint (faucet)</Text>
        {paused ? <Text color="red" bold>  POOL PAUSED — execution disabled</Text> : null}
      </Box>
      <Box>
        <Text color="gray">Faucet is open to everyone at contract level — amounts are free demo units.</Text>
      </Box>
      <Box marginTop={1}>
        <Box width={16}>
          <Text color="gray">Mint amount</Text>
        </Box>
        <Text bold color={amountStr ? 'white' : 'gray'}>
          {amountStr || 'type digits'}
        </Text>
        <Text color="gray"> A + {amountStr || '…'} B</Text>
      </Box>
      <Box marginTop={1}>
        <Text color="gray">
          Pool is{' '}
          <Text color={seeded ? 'green' : 'yellow'} bold>
            {seeded ? 'SEEDED' : 'NOT SEEDED'}
          </Text>
          {seeded ? ' — liquidity is on the liquidity pane (l)' : ' — seed via the CLI (mn-amm pools seed --execute)'}
        </Text>
      </Box>
      <Box marginTop={1}>
        <Text color="gray">enter to confirm the mint (prove ~1-2 min via the local proof server)</Text>
      </Box>
    </Box>
  );
}
