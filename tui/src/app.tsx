import { useCallback, useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { Box, Text, useApp, useInput } from 'ink';
import { Alert } from '@/components/ui/alert';
import { Spinner } from '@/components/ui/spinner';
import { Tabs } from '@/components/ui/tabs';
import type { Tab } from '@/components/ui/tabs';
import { useTheme } from '@/hooks/use-theme';
import type { AmmClient } from './client.js';
import type {
  AddLiquidityQuote,
  PoolBalance,
  PoolState,
  Quote,
  RemoveLiquidityQuote,
} from 'mn-amm-api/dist/api/src/amm/types.js';
import { PriceSampler, TradeJournal } from 'mn-amm-api/dist/api/src/amm/history.js';
import { STATUS } from './connect.js';
import { fmtBig, fmtClock, fmtDuration, errText, parseAmount, redact } from './format.js';
import { ActivityPane, type LogEntry } from './panes/activity.js';
import { ChartPane } from './panes/chart.js';
import { DashboardPane } from './panes/dashboard.js';
import { LiquidityPane, type LiquidityMode } from './panes/liquidity.js';
import { LogsPane } from './panes/logs.js';
import { MintPane } from './panes/mint.js';
import { SwapPane } from './panes/swap.js';

type Pane = 'dashboard' | 'swap' | 'liquidity' | 'mint' | 'chart' | 'activity' | 'logs';
type Side = 'AtoB' | 'BtoA';

interface Busy {
  readonly label: string;
  readonly startedAt: number;
}

type Confirm =
  | { readonly kind: 'swap'; readonly label: string }
  | { readonly kind: 'mint'; readonly label: string }
  | { readonly kind: 'addLiquidity'; readonly label: string }
  | { readonly kind: 'removeLiquidity'; readonly label: string }
  | { readonly kind: 'quit'; readonly label: string };

interface DataState {
  pool?: PoolState;
  paused?: boolean;
  balance?: PoolBalance;
  updatedAt?: number;
  readErr?: string;
}

const PANES: readonly Pane[] = ['dashboard', 'swap', 'liquidity', 'mint', 'chart', 'activity', 'logs'];
const SLIPPAGES: readonly number[] = [10, 50, 100];
/** Digit keys selecting the Logs pane level filter (mirrors logs.tsx order). */
const FILTER_KEYS = ['0', '1', '2'];
const REFRESH_MS = 30_000;
const QUOTE_DEBOUNCE_MS = 350;
const HISTORY_DIR = process.env.AMM_HISTORY_DIR ?? 'history';

export interface AppProps {
  readonly amm: AmmClient;
  readonly contract: string;
  readonly poolName?: string;
  readonly mode?: 'preprod' | 'demo';
  readonly historyDir?: string;
}

export function App({ amm, contract, poolName, mode = 'preprod', historyDir = HISTORY_DIR }: AppProps): JSX.Element {
  const { exit } = useApp();
  const [pane, setPane] = useState<Pane>('dashboard');
  const [data, setData] = useState<DataState>({});
  const [busy, setBusy] = useState<Busy | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [tick, setTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [side, setSide] = useState<Side>('AtoB');
  const [amountStr, setAmountStr] = useState('');
  const [slipIdx, setSlipIdx] = useState(1);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteErr, setQuoteErr] = useState<string | null>(null);
  const quoteSeq = useRef(0);
  const [mintStr, setMintStr] = useState('1000000');
  const [liqMode, setLiqMode] = useState<LiquidityMode>('add');
  const [liqStr, setLiqStr] = useState('');
  const [liqSlipIdx, setLiqSlipIdx] = useState(1);
  const [logsFilterIdx, setLogsFilterIdx] = useState(0);
  const [addQuote, setAddQuote] = useState<AddLiquidityQuote | null>(null);
  const [addErr, setAddErr] = useState<string | null>(null);
  const [removeQuote, setRemoveQuote] = useState<RemoveLiquidityQuote | null>(null);
  const [removeErr, setRemoveErr] = useState<string | null>(null);
  const liqSeq = useRef(0);
  const refreshSeq = useRef(0);
  const logId = useRef(0);
  // Shared history feed: the sampler pushes pool states to history/pool.jsonl;
  // the journal appends executed actions to history/trades.jsonl. Both are read
  // by the chart pane here and by the web UI's Chart tab (vite dev middleware).
  const samplerRef = useRef<PriceSampler | null>(null);
  const journalRef = useRef<TradeJournal | null>(null);

  useEffect(() => {
    const sampler = new PriceSampler(amm.api, { dir: historyDir });
    const journal = new TradeJournal({ dir: historyDir });
    samplerRef.current = sampler;
    journalRef.current = journal;
    sampler.start();
    return () => {
      sampler.stop();
      void sampler.flush();
      void journal.flush();
      samplerRef.current = null;
      journalRef.current = null;
    };
  }, [amm, historyDir]);

  const recordTrade = (event: Omit<Parameters<TradeJournal['record']>[0], 'ts' | 'agent'>): void => {
    void journalRef.current?.record({ agent: 'tui', ...event }).catch(() => undefined);
  };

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

  // Re-render ticker so the busy elapsed counter advances (Spinner animates itself).
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => setTick((s) => s + 1), 500);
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

  // Debounced live quote for the liquidity pane (add: B auto-matched at the
  // pool ratio; remove: proportional slice). Same sequence-guard pattern as swap.
  useEffect(() => {
    if (pane !== 'liquidity') return;
    const amount = parseAmount(liqStr);
    if (amount === null || amount === 0n || data.pool?.seeded !== true) {
      liqSeq.current += 1;
      setAddQuote(null);
      setAddErr(null);
      setRemoveQuote(null);
      setRemoveErr(null);
      return;
    }
    const pool = data.pool;
    const timer = setTimeout(() => {
      const seq = ++liqSeq.current;
      void (async () => {
        try {
          if (liqMode === 'add') {
            const amountB = (amount * pool.reserveB) / pool.reserveA;
            const q = await amm.api.quoteAddLiquidity(amount, amountB, SLIPPAGES[liqSlipIdx]);
            if (seq !== liqSeq.current) return;
            setAddQuote(q);
            setAddErr(null);
          } else {
            const q = await amm.api.quoteRemoveLiquidity(amount, SLIPPAGES[liqSlipIdx]);
            if (seq !== liqSeq.current) return;
            setRemoveQuote(q);
            setRemoveErr(null);
          }
        } catch (error) {
          if (seq !== liqSeq.current) return;
          setAddQuote(null);
          setRemoveQuote(null);
          const text = errText(error);
          if (liqMode === 'add') setAddErr(text);
          else setRemoveErr(text);
        }
      })();
    }, QUOTE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [pane, liqMode, liqStr, liqSlipIdx, data.updatedAt, data.pool, amm]);

  const runAction = async (label: string, fn: () => Promise<string>): Promise<void> => {
    const started = Date.now();
    setBusy({ label, startedAt: started });
    setConfirm(null); // clear the dialog so pane-nav keys stay live while busy
    try {
      const detail = await fn();
      pushLog({ label, ok: true, detail, durationMs: Date.now() - started });
    } catch (error) {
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
      const pool = data.pool;
      recordTrade({ kind: 'faucet', price: pool && pool.reserveA > 0n ? Number(pool.reserveB) / Number(pool.reserveA) : 0 });
      return `minted A ${fmtBig(coinA.value)} · B ${fmtBig(coinB.value)}`;
    });
  };

  const execSwap = (): void => {
    const amount = parseAmount(amountStr);
    if (amount === null) return;
    void runAction(`swap ${side === 'AtoB' ? 'A→B' : 'B→A'} ${fmtBig(amount)}`, async () => {
      const result = await amm.api.swap({ side, amountIn: amount, slippageBps: SLIPPAGES[slipIdx] });
      amm.vault?.consume(result.coin);
      recordTrade({
        kind: 'swap',
        side,
        amountIn: amount.toString(),
        amountOut: result.quote.amountOut.toString(),
        price: Number(result.quote.amountOut) / Number(amount),
        txId: result.txId,
      });
      return `tx ${redact(result.txId)} · out ${fmtBig(result.quote.amountOut)}`;
    });
  };

  const execAddLiquidity = (): void => {
    const amountA = parseAmount(liqStr);
    const pool = data.pool;
    if (amountA === null || !pool || pool.reserveA === 0n) return;
    const amountB = (amountA * pool.reserveB) / pool.reserveA;
    void runAction(`add LP ${fmtBig(amountA)}A+${fmtBig(amountB)}B`, async () => {
      const result = await amm.api.addLiquidity({ amountA, amountB, slippageBps: SLIPPAGES[liqSlipIdx] });
      amm.vault?.consume(result.coinA);
      amm.vault?.consume(result.coinB);
      amm.vault?.record(result.lpCoin);
      recordTrade({
        kind: 'addLiquidity',
        amountIn: `${amountA.toString()}A+${amountB.toString()}B`,
        lp: result.quote.lpOut.toString(),
        price: Number(result.quote.reserveB) / Number(result.quote.reserveA),
        txId: result.txId,
      });
      setLiqStr('');
      return `tx ${redact(result.txId)} · +${fmtBig(result.quote.lpOut)} LP`;
    });
  };

  const execRemoveLiquidity = (): void => {
    const lpAmount = parseAmount(liqStr);
    if (lpAmount === null) return;
    void runAction(`remove LP ${fmtBig(lpAmount)}`, async () => {
      const result = await amm.api.removeLiquidity({ lpAmount, slippageBps: SLIPPAGES[liqSlipIdx] });
      amm.vault?.consume(result.lpCoin);
      amm.vault?.record(...result.coins);
      recordTrade({
        kind: 'removeLiquidity',
        amountIn: lpAmount.toString(),
        lp: lpAmount.toString(),
        price: Number(result.quote.reserveB) / Number(result.quote.reserveA),
        txId: result.txId,
      });
      setLiqStr('');
      return `tx ${redact(result.txId)} · → ${fmtBig(result.quote.aOut)}A+${fmtBig(result.quote.bOut)}B`;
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

  const tryAddLiquidity = (): void => {
    const amountA = parseAmount(liqStr);
    const pool = data.pool;
    if (amountA === null || amountA === 0n || !pool) return;
    if (data.paused) {
      pushLog({ label: 'add liquidity', ok: false, detail: 'pool paused — execution disabled' });
      return;
    }
    if (addErr || !addQuote) return;
    const amountB = (amountA * pool.reserveB) / pool.reserveA;
    if ((data.balance?.totalA ?? 0n) < amountA || (data.balance?.totalB ?? 0n) < amountB) {
      pushLog({
        label: 'add liquidity',
        ok: false,
        detail: `insufficient coins: need ${fmtBig(amountA)}A+${fmtBig(amountB)}B, hold ${fmtBig(data.balance?.totalA ?? 0n)}A+${fmtBig(data.balance?.totalB ?? 0n)}B`,
      });
      return;
    }
    setConfirm({
      kind: 'addLiquidity',
      label: `add ${fmtBig(amountA)}A+${fmtBig(amountB)}B for ≥ ${fmtBig(addQuote.minLpOut)} LP`,
    });
  };

  const tryRemoveLiquidity = (): void => {
    const lpAmount = parseAmount(liqStr);
    if (lpAmount === null || lpAmount === 0n) return;
    if (data.paused) {
      pushLog({ label: 'remove liquidity', ok: false, detail: 'pool paused — execution disabled' });
      return;
    }
    if (removeErr || !removeQuote) return;
    if ((data.balance?.totalLp ?? 0n) < lpAmount) {
      pushLog({
        label: 'remove liquidity',
        ok: false,
        detail: `insufficient LP: have ${fmtBig(data.balance?.totalLp ?? 0n)} < ${fmtBig(lpAmount)}`,
      });
      return;
    }
    setConfirm({
      kind: 'removeLiquidity',
      label: `burn ${fmtBig(lpAmount)} LP for ≥ ${fmtBig(removeQuote.minA)}A+${fmtBig(removeQuote.minB)}B`,
    });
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
        else if (confirm.kind === 'addLiquidity') execAddLiquidity();
        else if (confirm.kind === 'removeLiquidity') execRemoveLiquidity();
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
    if (input === 'l') {
      setPane('liquidity');
      return;
    }
    if (input === 'm') {
      setPane('mint');
      return;
    }
    if (input === 'c') {
      setPane('chart');
      return;
    }
    if (input === 'a') {
      setPane('activity');
      return;
    }
    if (input === 'e') {
      setPane('logs');
      return;
    }
    if (input === 'r' && !busy) {
      void refresh();
      return;
    }

    if (busy) return;

    if (pane === 'logs') {
      const idx = FILTER_KEYS.indexOf(input);
      if (idx >= 0) setLogsFilterIdx(idx);
      return;
    }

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
      return;
    }

    if (pane === 'liquidity') {
      if (key.return) {
        if (liqMode === 'add') tryAddLiquidity();
        else tryRemoveLiquidity();
        return;
      }
      if (input === 'x') {
        setLiqMode((prev) => (prev === 'add' ? 'remove' : 'add'));
        setLiqStr('');
        liqSeq.current += 1;
        setAddQuote(null);
        setAddErr(null);
        setRemoveQuote(null);
        setRemoveErr(null);
        return;
      }
      if (input === 'g') {
        setLiqSlipIdx((prev) => (prev + 1) % SLIPPAGES.length);
        return;
      }
      if (key.upArrow) {
        const current = parseAmount(liqStr) ?? 0n;
        const next = current === 0n ? 1_000n : current * 10n;
        const text = next.toString();
        setLiqStr(text.length > 18 ? liqStr : text);
        return;
      }
      if (key.downArrow) {
        const current = parseAmount(liqStr) ?? 0n;
        const next = current >= 10n ? current / 10n : 0n;
        setLiqStr(next === 0n ? '' : next.toString());
        return;
      }
      if (key.backspace || key.delete) {
        setLiqStr((prev) => prev.slice(0, -1));
        return;
      }
      if (/^\d+$/.test(input)) {
        setLiqStr((prev) => (prev + input).slice(0, 18));
        return;
      }
    }
  });

  const elapsed = busy ? Date.now() - busy.startedAt : 0;
  const spendTotal = side === 'AtoB' ? data.balance?.totalA : data.balance?.totalB;
  const theme = useTheme();

  const paneContent = (name: Pane): JSX.Element | null => {
    if (name === 'dashboard') {
      return (
        <DashboardPane
          pool={data.pool}
          paused={data.paused}
          balance={data.balance}
          updatedAt={data.updatedAt}
          readErr={data.readErr}
          refreshing={refreshing}
        />
      );
    }
    if (name === 'swap') {
      return (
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
      );
    }
    if (name === 'liquidity') {
      return (
        <LiquidityPane
          mode={liqMode}
          amountStr={liqStr}
          slippageBps={SLIPPAGES[liqSlipIdx]}
          pool={data.pool}
          balance={data.balance}
          addQuote={addQuote ?? undefined}
          addErr={addErr ?? undefined}
          removeQuote={removeQuote ?? undefined}
          removeErr={removeErr ?? undefined}
          paused={data.paused}
        />
      );
    }
    if (name === 'mint') return <MintPane amountStr={mintStr} paused={data.paused} seeded={data.pool?.seeded} />;
    if (name === 'chart') return <ChartPane pool={data.pool} historyDir={historyDir} />;
    if (name === 'activity') return <ActivityPane log={log} />;
    return <LogsPane filterIdx={logsFilterIdx} />;
  };

  const tabs: Tab[] = PANES.map((name) => ({
    key: name,
    label: `${name[0].toUpperCase()}${name.slice(1)}`,
    content: paneContent(name),
  }));

  return (
    <Box flexDirection="column" paddingX={1}>
      <Box>
        <Text bold color={theme.colors.primary}>
          ◈ Midnight AMM
        </Text>
        <Text>
          {'  '}
          {mode === 'demo' ? <Text color={theme.colors.warning}>demo</Text> : 'preprod'}
          {' · '}
          <Text color={theme.colors.foreground}>{poolName ?? 'custom'}</Text>
          {' · '}
          {redact(contract)}
          {' · '}
          {STATUS.wallet}
        </Text>
      </Box>
      <Box marginTop={1} flexGrow={1}>
        <Tabs
          tabs={tabs}
          value={pane}
          onValueChange={(key) => setPane(key as Pane)}
          isActive={false}
          paddingY={0}
        />
      </Box>
      <Box marginTop={1}>
        <Text dimColor>
          prove {STATUS.prove} · balance {STATUS.balance} · serve {STATUS.serve} · updated {fmtClock(data.updatedAt)}
          {data.readErr ? <Text color={theme.colors.error}> · read err</Text> : null}
        </Text>
      </Box>
      <Box>
        {busy ? (
          <Box>
            <Spinner label={busy.label} color={theme.colors.warning} />
            <Text color="gray"> {fmtDuration(elapsed)}</Text>
          </Box>
        ) : confirm ? (
          <Alert variant="warning" bordered={false} title={confirm.label}>
            <Text>
              <Text bold>[enter]</Text> confirm · <Text bold>[esc]</Text> cancel
            </Text>
          </Alert>
        ) : (
          <Text dimColor>
            d/s/l/m/c/a/e · tab switch · r refresh · enter confirm · q quit
            {pane === 'swap' ? ' · digits amount · ←/→ dir · ↑/↓ ×10 · g slippage' : ''}
            {pane === 'liquidity' ? ' · digits amount · x add/remove · ↑/↓ ×10 · g slippage' : ''}
            {pane === 'logs' ? ' · 0/1/2 filter · j/k scroll · f follow' : ''}
          </Text>
        )}
      </Box>
    </Box>
  );
}
