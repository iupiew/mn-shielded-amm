import { useCallback, useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { Box, Text, useApp, useInput } from 'ink';
import type { PreprodAmm } from 'mn-amm-api/dist/api/src/amm/preprod.js';
import type { PoolBalance, PoolState, Quote } from 'mn-amm-api/dist/api/src/amm/types.js';
import { STATUS } from './connect.js';
import { fmtBig, fmtClock, fmtDuration, errText, parseAmount, redact } from './format.js';
import { ActivityPane, type LogEntry } from './panes/activity.js';
import { DashboardPane } from './panes/dashboard.js';
import { MintPane } from './panes/mint.js';
import { SwapPane } from './panes/swap.js';

type Pane = 'dashboard' | 'swap' | 'mint' | 'activity';
type Side = 'AtoB' | 'BtoA';

interface Busy {
  readonly label: string;
  readonly startedAt: number;
}

type Confirm =
  | { readonly kind: 'swap'; readonly label: string }
  | { readonly kind: 'mint'; readonly label: string }
  | { readonly kind: 'quit'; readonly label: string };

interface DataState {
  pool?: PoolState;
  paused?: boolean;
  balance?: PoolBalance;
  updatedAt?: number;
  readErr?: string;
}

const PANES: readonly Pane[] = ['dashboard', 'swap', 'mint', 'activity'];
const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const SLIPPAGES: readonly number[] = [10, 50, 100];
const REFRESH_MS = 30_000;
const QUOTE_DEBOUNCE_MS = 350;

export interface AppProps {
  readonly amm: PreprodAmm;
  readonly contract: string;
  readonly poolName?: string;
}

export function App({ amm, contract, poolName }: AppProps): JSX.Element {
  const { exit } = useApp();
  const [pane, setPane] = useState<Pane>('dashboard');
  const [data, setData] = useState<DataState>({});
  const [busy, setBusy] = useState<Busy | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [spin, setSpin] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [side, setSide] = useState<Side>('AtoB');
  const [amountStr, setAmountStr] = useState('');
  const [slipIdx, setSlipIdx] = useState(1);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteErr, setQuoteErr] = useState<string | null>(null);
  const quoteSeq = useRef(0);
  const [mintStr, setMintStr] = useState('1000000');
  const refreshSeq = useRef(0);
  const logId = useRef(0);

  const pushLog = (entry: { label: string; ok: boolean; detail: string; durationMs?: number }): void => {
    setLog((prev) => [
      { id: ++logId.current, at: Date.now(), durationMs: entry.durationMs ?? 0, ...entry },
      ...prev,
    ].slice(0, 50));
  };

  const refresh = useCallback(async (): Promise<void> => {
    const seq = ++refreshSeq.current;
    setRefreshing(true);
    const [poolR, pausedR, balR] = await Promise.allSettled([amm.api.poolState(), amm.api.isPaused(), amm.api.balance()]);
    if (seq !== refreshSeq.current) return;
    setData((prev) => {
      const firstErr = [poolR, pausedR, balR].find((r) => r.status === 'rejected');
      return {
        pool: poolR.status === 'fulfilled' ? poolR.value : prev.pool,
        paused: pausedR.status === 'fulfilled' ? pausedR.value : prev.paused,
        balance: balR.status === 'fulfilled' ? balR.value : prev.balance,
        updatedAt: poolR.status === 'fulfilled' ? Date.now() : prev.updatedAt,
        readErr: firstErr && firstErr.status === 'rejected' ? errText(firstErr.reason) : undefined,
      };
    });
    setRefreshing(false);
  }, [amm]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // 30 s auto-poll while the dashboard is focused and nothing is in flight.
  useEffect(() => {
    if (pane !== 'dashboard' || busy || confirm) return;
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [pane, busy, confirm, refresh]);

  // Busy spinner + elapsed ticker.
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => setSpin((s) => s + 1), 500);
    return () => clearInterval(timer);
  }, [busy]);

  // Debounced live quote while the swap pane edits (also re-runs after refresh).
  // A sequence guard drops stale in-flight responses: clearTimeout only cancels
  // pending timers, so an older slower quote could otherwise overwrite a newer one.
  useEffect(() => {
    if (pane !== 'swap') return;
    const amount = parseAmount(amountStr);
    if (amount === null || amount === 0n) {
      quoteSeq.current += 1;
      setQuote(null);
      setQuoteErr(null);
      return;
    }
    const timer = setTimeout(() => {
      const seq = ++quoteSeq.current;
      void (async () => {
        try {
          const q = await amm.api.quote(side, amount, SLIPPAGES[slipIdx]);
          if (seq !== quoteSeq.current) return;
          setQuote(q);
          setQuoteErr(null);
        } catch (error) {
          if (seq !== quoteSeq.current) return;
          setQuote(null);
          setQuoteErr(errText(error));
        }
      })();
    }, QUOTE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [pane, amountStr, side, slipIdx, data.updatedAt, amm]);

  const runAction = async (label: string, fn: () => Promise<string>): Promise<void> => {
    const started = Date.now();
    setBusy({ label, startedAt: started });
    try {
      const detail = await fn();
      pushLog({ label, ok: true, detail, durationMs: Date.now() - started });
    } catch (error) {
      console.error('[tui] action failed:', String(error));
      pushLog({ label, ok: false, detail: errText(error), durationMs: Date.now() - started });
    } finally {
      setBusy(null);
      setConfirm(null);
      void refresh();
    }
  };

  const execMint = (): void => {
    const amount = parseAmount(mintStr) ?? 1_000_000n;
    void runAction(`faucet ${fmtBig(amount)} A+B`, async () => {
      const [coinA, coinB] = await amm.api.faucet({ amountA: amount, amountB: amount });
      amm.vault?.record(coinA, coinB);
      return `minted A ${fmtBig(coinA.value)} · B ${fmtBig(coinB.value)}`;
    });
  };

  const execSwap = (): void => {
    const amount = parseAmount(amountStr);
    if (amount === null) return;
    void runAction(`swap ${side === 'AtoB' ? 'A→B' : 'B→A'} ${fmtBig(amount)}`, async () => {
      const result = await amm.api.swap({ side, amountIn: amount, slippageBps: SLIPPAGES[slipIdx] });
      amm.vault?.consume(result.coin);
      return `tx ${redact(result.txId)} · out ${fmtBig(result.quote.amountOut)}`;
    });
  };

  const trySwap = (): void => {
    const amount = parseAmount(amountStr);
    if (amount === null || amount === 0n) return;
    if (data.paused) {
      pushLog({ label: 'swap', ok: false, detail: 'pool paused — execution disabled' });
      return;
    }
    if (quoteErr || !quote) return;
    const spendTotal = side === 'AtoB' ? (data.balance?.totalA ?? 0n) : (data.balance?.totalB ?? 0n);
    if (spendTotal < amount) {
      pushLog({
        label: 'swap',
        ok: false,
        detail: `insufficient ${side === 'AtoB' ? 'A' : 'B'} coins: have ${fmtBig(spendTotal)} < ${fmtBig(amount)}`,
      });
      return;
    }
    setConfirm({
      kind: 'swap',
      label: `swap ${fmtBig(amount)} ${side === 'AtoB' ? 'A→B' : 'B→A'} (min ${fmtBig(quote.minAmountOut)})`,
    });
  };

  const tryMint = (): void => {
    const amount = parseAmount(mintStr) ?? 1_000_000n;
    if (data.paused) {
      pushLog({ label: 'mint', ok: false, detail: 'pool paused — execution disabled' });
      return;
    }
    setConfirm({ kind: 'mint', label: `mint ${fmtBig(amount)} A + ${fmtBig(amount)} B` });
  };

  const stepAmount = (up: boolean): void => {
    const current = parseAmount(amountStr) ?? 0n;
    let next: bigint;
    if (up) next = current === 0n ? 1_000n : current * 10n;
    else next = current >= 10n ? current / 10n : 0n;
    const text = next.toString();
    setAmountStr(next === 0n || text.length > 18 ? '' : text);
  };

  useInput((input, key) => {
    // Quit: q or Ctrl-C (confirmed while an action is in flight).
    if (input === 'q' || (key.ctrl && input === 'c')) {
      if (confirm) {
        setConfirm(null);
        return;
      }
      if (busy) {
        setConfirm({ kind: 'quit', label: 'action in flight — quit anyway?' });
        return;
      }
      exit();
      return;
    }

    if (confirm) {
      if (key.return) {
        if (confirm.kind === 'quit') exit();
        else if (confirm.kind === 'mint') execMint();
        else execSwap();
        return;
      }
      if (key.escape) setConfirm(null);
      return;
    }

    // Pane navigation (letters stay free: amount inputs accept digits only).
    if (key.tab) {
      const idx = PANES.indexOf(pane);
      const next = (idx + (key.shift ? PANES.length - 1 : 1)) % PANES.length;
      setPane(PANES[next]);
      return;
    }
    if (input === 'd') {
      setPane('dashboard');
      return;
    }
    if (input === 's') {
      setPane('swap');
      return;
    }
    if (input === 'm') {
      setPane('mint');
      return;
    }
    if (input === 'a') {
      setPane('activity');
      return;
    }
    if (input === 'r' && !busy) {
      void refresh();
      return;
    }

    if (busy) return;

    if (pane === 'swap') {
      if (key.return) {
        trySwap();
        return;
      }
      if (key.leftArrow || key.rightArrow) {
        setSide((prev) => (prev === 'AtoB' ? 'BtoA' : 'AtoB'));
        setQuote(null);
        setQuoteErr(null);
        return;
      }
      if (key.upArrow) {
        stepAmount(true);
        return;
      }
      if (key.downArrow) {
        stepAmount(false);
        return;
      }
      if (key.backspace || key.delete) {
        setAmountStr((prev) => prev.slice(0, -1));
        return;
      }
      if (input === 'g') {
        setSlipIdx((prev) => (prev + 1) % SLIPPAGES.length);
        return;
      }
      if (/^\d+$/.test(input)) {
        setAmountStr((prev) => (prev + input).slice(0, 18));
        return;
      }
      return;
    }

    if (pane === 'mint') {
      if (key.return) {
        tryMint();
        return;
      }
      if (key.backspace || key.delete) {
        setMintStr((prev) => prev.slice(0, -1));
        return;
      }
      if (/^\d+$/.test(input)) {
        setMintStr((prev) => (prev + input).slice(0, 12));
        return;
      }
    }
  });

  const elapsed = busy ? Date.now() - busy.startedAt : 0;
  const spendTotal = side === 'AtoB' ? data.balance?.totalA : data.balance?.totalB;

  return (
    <Box flexDirection="column" paddingX={1}>
      <Box>
        <Text bold color="cyan">
          ◈ Midnight AMM
        </Text>
        <Text>
          {'  preprod · '}
          <Text color="white">{poolName ?? 'custom'}</Text>
          {' · '}
          {redact(contract)}
          {' · '}
          {STATUS.wallet}
        </Text>
      </Box>
      <Box marginY={0}>
        {PANES.map((name) => (
          <Box key={name} marginRight={2}>
            <Text bold={name === pane} color={name === pane ? 'cyan' : 'gray'}>
              {name[0].toUpperCase()}
              {name.slice(1)}
            </Text>
          </Box>
        ))}
      </Box>
      <Box flexDirection="column" marginTop={1} flexGrow={1}>
        {pane === 'dashboard' ? (
          <DashboardPane
            pool={data.pool}
            paused={data.paused}
            balance={data.balance}
            updatedAt={data.updatedAt}
            readErr={data.readErr}
            refreshing={refreshing}
          />
        ) : null}
        {pane === 'swap' ? (
          <SwapPane
            side={side}
            amountStr={amountStr}
            slippageBps={SLIPPAGES[slipIdx]}
            quote={quote ?? undefined}
            quoteErr={quoteErr ?? undefined}
            paused={data.paused}
            spendable={spendTotal !== undefined && parseAmount(amountStr) !== null && spendTotal >= (parseAmount(amountStr) ?? 0n)}
            spendTotal={spendTotal}
          />
        ) : null}
        {pane === 'mint' ? <MintPane amountStr={mintStr} paused={data.paused} seeded={data.pool?.seeded} /> : null}
        {pane === 'activity' ? <ActivityPane log={log} /> : null}
      </Box>
      <Box marginTop={1}>
        <Text dimColor>
          prove {STATUS.prove} · balance {STATUS.balance} · serve {STATUS.serve} · updated {fmtClock(data.updatedAt)}
          {data.readErr ? <Text color="red"> · read err</Text> : null}
        </Text>
      </Box>
      <Box>
        {busy ? (
          <Text color="yellow">
            {SPINNER[spin % SPINNER.length]} {busy.label} {fmtDuration(elapsed)}
          </Text>
        ) : confirm ? (
          <Text color="yellow">
            ⚠ {confirm.label} — <Text bold>[enter]</Text> confirm · <Text bold>[esc]</Text> cancel
          </Text>
        ) : (
          <Text dimColor>
            d/s/m/a · tab switch · r refresh · enter confirm · q quit
            {pane === 'swap' ? ' · digits amount · ←/→ dir · ↑/↓ ×10 · g slippage' : ''}
          </Text>
        )}
      </Box>
    </Box>
  );
}
