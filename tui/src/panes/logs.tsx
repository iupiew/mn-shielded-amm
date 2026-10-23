import type { JSX } from 'react';
import { Box, Text, useStdout } from 'ink';
import { Log } from '@/components/ui/log';
import type { LogEntry } from '@/components/ui/log';
import { useDiagnostics } from '../diagnostics.js';
import type { DiagLevel } from '../diagnostics.js';

/** Level filter shown in the pane: 0 all · 1 warn+ · 2 errors. */
const FILTERS: readonly { readonly key: string; readonly label: string; readonly levels: readonly DiagLevel[] }[] = [
  { key: '0', label: 'all', levels: ['debug', 'info', 'warn', 'error'] },
  { key: '1', label: 'warn+', levels: ['warn', 'error'] },
  { key: '2', label: 'errors', levels: ['error'] },
];

export interface LogsPaneProps {
  readonly filterIdx: number;
}

export function LogsPane({ filterIdx }: LogsPaneProps): JSX.Element {
  const entries = useDiagnostics();
  const { stdout } = useStdout();
  const filter = FILTERS[filterIdx] ?? FILTERS[0];
  const allowed = new Set<string>(filter.levels);
  // Store is newest-first; the Log component tails the bottom, so feed oldest-first.
  const mapped: LogEntry[] = [];
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry && allowed.has(entry.level)) {
      mapped.push({ level: entry.level, message: entry.message, timestamp: new Date(entry.at) });
    }
  }
  const height = Math.max(6, (stdout.rows ?? 24) - 10);
  return (
    <Box flexDirection="column">
      <Box marginBottom={1}>
        <Text bold>Logs</Text>
        <Text color="gray">
          {'  '}
          {mapped.length}/{entries.length} lines · console capture (redacted) · tee logs/tui-*.log · 0 {FILTERS[0].label} · 1{' '}
          {FILTERS[1].label} · 2 {FILTERS[2].label}
        </Text>
      </Box>
      <Log entries={mapped} height={height} showTimestamp follow aria-label="Captured diagnostics" />
    </Box>
  );
}
