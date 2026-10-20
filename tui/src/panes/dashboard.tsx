import type { JSX } from 'react';
import { Box, Text } from 'ink';
import type { PoolBalance, PoolState } from 'mn-amm-api/dist/api/src/amm/types.js';
import { fmtBig, fmtClock, fmtPrice } from '../format.js';

export interface DashboardProps {
  readonly pool?: PoolState;
  readonly paused?: boolean;
  readonly balance?: PoolBalance;
  readonly updatedAt?: number;
  readonly readErr?: string;
  readonly refreshing: boolean;
}

function Stat({ label, value, unit }: { label: string; value: string; unit?: string }): JSX.Element {
  return (
    <Box>
      <Box width={16}>
        <Text color="gray">{label}</Text>
      </Box>
      <Text bold>{value}</Text>
      {unit ? <Text color="gray"> {unit}</Text> : null}
    </Box>
  );
}

export function DashboardPane({ pool, paused, balance, updatedAt, readErr, refreshing }: DashboardProps): JSX.Element {
  if (!pool && !readErr) {
    return (
      <Box>
        <Text color="gray">loading pool state…</Text>
      </Box>
    );
  }
  return (
    <Box flexDirection="column">
      <Box>
        <Box flexDirection="column" width="58%">
          <Box marginBottom={1}>
            <Text bold>Pool </Text>
            {paused === undefined ? (
              <Text color="gray">…</Text>
            ) : paused ? (
              <Text color="red" bold>PAUSED</Text>
            ) : (
              <Text color="green" bold>LIVE</Text>
            )}
            {refreshing ? <Text color="gray">  ⟳</Text> : null}
          </Box>
          <Stat label="RESERVE A" value={pool ? fmtBig(pool.reserveA) : '…'} />
          <Stat label="RESERVE B" value={pool ? fmtBig(pool.reserveB) : '…'} />
          <Stat label="LP SUPPLY" value={pool ? fmtBig(pool.lpSupply) : '…'} />
          <Box marginTop={1}>
            <Text>
              1 A = <Text color="cyan">{pool ? fmtPrice(pool.reserveA, pool.reserveB) : '—'}</Text> B
              {'   '}
              1 B = <Text color="cyan">{pool ? fmtPrice(pool.reserveB, pool.reserveA) : '—'}</Text> A
            </Text>
          </Box>
          <Box marginTop={0}>
            <Text color="gray">
              {pool && !pool.seeded ? 'not seeded · ' : ''}
              fee 0.3% · raw token units · updated {fmtClock(updatedAt)}
            </Text>
          </Box>
        </Box>
        <Box flexDirection="column" flexGrow={1}>
          <Box marginBottom={1}>
            <Text bold>Balances</Text>
          </Box>
          <Stat label="A" value={balance ? fmtBig(balance.totalA) : '…'} unit={balance ? `${balance.coinA.length} coins` : ''} />
          <Stat label="B" value={balance ? fmtBig(balance.totalB) : '…'} unit={balance ? `${balance.coinB.length} coins` : ''} />
          <Stat label="LP" value={balance ? fmtBig(balance.totalLp) : '…'} unit={balance ? `${balance.lpCoins.length} coins` : ''} />
          <Box marginTop={1}>
            <Text color="gray">{balance ? `${balance.otherCoins.length} other coins (other colors)` : ''}</Text>
          </Box>
        </Box>
      </Box>
      {readErr ? (
        <Box marginTop={1}>
          <Text color="red">read error: {readErr.slice(0, 110)}</Text>
        </Box>
      ) : null}
    </Box>
  );
}
