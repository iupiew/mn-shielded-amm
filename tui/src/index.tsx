/**
 * mn-amm-tui — terminal MVP over the AMM api/ (green path only).
 * Connects like the CLI (createPreprodAmm), renders with ink.
 * @module
 */

import type { JSX } from 'react';
import { Box, Text, render } from 'ink';
import { App } from './app.js';
import { connectTui, loadPreprod, parseArgs, resolveContract, HELP } from './connect.js';
import { errText, redact } from './format.js';

function Splash(): JSX.Element {
  return (
    <Box paddingX={1}>
      <Text bold color="cyan">
        ◈ Midnight AMM
      </Text>
      <Text>  preprod · connecting…</Text>
    </Box>
  );
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(HELP);
    return;
  }

  const screen = render(<Splash />);
  try {
    const mod = await loadPreprod();
    const { contract, poolName } = await resolveContract(args, mod);
    const amm = await connectTui(contract, mod);
    screen.rerender(<App amm={amm} contract={contract} poolName={poolName} />);
    await screen.waitUntilExit();
    amm.close();
    process.exit(0);
  } catch (error) {
    screen.unmount();
    console.error(`mn-amm-tui: ${errText(error)}`);
    process.exit(1);
  }
}

void main();
