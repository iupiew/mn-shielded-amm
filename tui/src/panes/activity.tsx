import type { JSX } from 'react';
import { Box, Text } from 'ink';
import { fmtClock, fmtDuration } from '../format.js';

export interface LogEntry {
  readonly id: number;
  readonly label: string;
  readonly ok: boolean;
  readonly detail: string;
  readonly at: number;
  readonly durationMs: number;
}

export interface ActivityPaneProps {
  readonly log: readonly LogEntry[];
}

export function ActivityPane({ log }: ActivityPaneProps): JSX.Element {
  return (
    <Box flexDirection="column">
      <Box marginBottom={1}>
        <Text bold>Activity</Text>
        <Text color="gray">  {log.length} entries</Text>
      </Box>
      {log.length === 0 ? (
        <Text color="gray">no actions yet — confirmations and errors show up here</Text>
      ) : (
        log.slice(0, 8).map((entry) => (
          <Box key={entry.id}>
            <Box width={11}>
              <Text color="gray">{fmtClock(entry.at)}</Text>
            </Box>
            <Box width={7}>
              <Text color={entry.ok ? 'green' : 'red'} bold>
                {entry.ok ? 'ok' : 'error'}
              </Text>
            </Box>
            <Box width={26}>
              <Text>{entry.label}</Text>
            </Box>
            <Box flexGrow={1}>
              <Text color={entry.ok ? 'gray' : 'red'}>
                {entry.detail.length > 74 ? `${entry.detail.slice(0, 74)}…` : entry.detail}
              </Text>
            </Box>
            <Text color="gray">{entry.durationMs ? fmtDuration(entry.durationMs) : ''}</Text>
          </Box>
        ))
      )}
    </Box>
  );
}
