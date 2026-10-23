/**
 * mn-amm-tui — terminal MVP over the AMM api/ (green path only).
 * Connects like the CLI (createPreprodAmm), renders with ink.
 * @module
 */

import type { JSX } from 'react';
import { Box, Text, render } from 'ink';
import { App } from './app.js';
import { connectTui, loadPreprod, parseArgs, resolveContract, HELP } from './connect.js';
import { installDiagnostics, restoreConsole } from './diagnostics.js';
import { createDemoAmm } from './demo.js';
import { errText } from './format.js';
import { ThemeProvider } from '@/providers/theme-provider';
import { opencodeTheme } from '@/lib/terminal-themes/opencode';

function Splash({ mode }: { readonly mode: string }): JSX.Element {
  return (
    <ThemeProvider theme={opencodeTheme}>
      <Box paddingX={1}>
        <Text bold color="cyan">
          ◈ Midnight AMM
        </Text>
        <Text>  {mode} · connecting…</Text>
      </Box>
    </ThemeProvider>
  );
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(HELP);
    return;
  }

  const screen = render(<Splash mode={args.demo ? 'demo' : 'preprod'} />);
  installDiagnostics();
  try {
    if (args.demo) {
      const amm = createDemoAmm();
      screen.rerender(
        <ThemeProvider theme={opencodeTheme}>
          <App
            amm={amm}
            contract={'demo'.padEnd(64, '0')}
            poolName="demo-pool"
            mode="demo"
            historyDir="history-demo"
          />
        </ThemeProvider>,
      );
      await screen.waitUntilExit();
      amm.close();
      process.exit(0);
    }
    const mod = await loadPreprod();
    const { contract, poolName } = await resolveContract(args, mod);
    const amm = await connectTui(contract, mod);
    screen.rerender(
      <ThemeProvider theme={opencodeTheme}>
        <App amm={amm} contract={contract} poolName={poolName} mode="preprod" />
      </ThemeProvider>,
    );
    await screen.waitUntilExit();
    amm.close();
    process.exit(0);
  } catch (error) {
    screen.unmount();
    restoreConsole();
    console.error(`mn-amm-tui: ${errText(error)}`);
    process.exit(1);
  }
}

void main();
