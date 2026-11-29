/**
 * Agents-tab data: polls the history files the agent runner writes, served by
 * the vite dev plugin (`/history/agents/…` — see vite.config.ts).
 *
 * Protocol (shared with agents/src/live.ts + session.ts, mirrored here as
 * plain JSON shapes since the UI may only depend on the api workspace):
 *   live.json     `{updatedTs, sessions: LiveSessionEntry[]}` — running +
 *                 stopped sessions with heartbeat counters
 *   <id>.jsonl    one net-worth sample per line: `{ts, worthA, totalA, totalB,
 *                 totalLp, price}`
 *   results.json  `{ts, contract, ticks, tickMs, agents: ResultRow[]}` —
 *                 end-of-run summary table
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { historyUrl } from './config';

/** Same shape as agents/src LiveSessionEntry. */
export interface LiveSession {
  readonly id: string;
  /** Display name from --name (defaults to the id when the agent omitted it). */
  readonly name?: string;
  readonly strategy: string;
  readonly label: string;
  readonly contract: string;
  readonly startedTs: string;
  readonly status: 'running' | 'stopped';
  readonly stoppedTs?: string;
  readonly heartbeatTs?: number;
  readonly ticks?: number;
  readonly swaps?: number;
  readonly faucets?: number;
  readonly errors?: number;
  readonly lastDecision?: { readonly kind: string; readonly reason: string; readonly ts: number } | null;
}

/** Same shape as agents/src NetWorthSample (worthA marked in units of A). */
export interface NetWorthSample {
  readonly ts: number;
  readonly worthA: number;
  readonly totalA: string;
  readonly totalB: string;
  readonly totalLp: string;
  readonly price: number | null;
}

/** Same shape as agents/src ResultRow (end-of-run summary row). */
export interface AgentResultRow {
  readonly id: string;
  readonly strategy: string;
  readonly ticks: number;
  readonly actions: number;
  readonly swaps: number;
  readonly faucets: number;
  readonly errors: number;
  readonly startWorthA: number;
  readonly endWorthA: number;
  readonly pnlPct: number;
  readonly vsBaseline?: number | null;
}

export interface AgentRunResult {
  readonly ts: number;
  readonly network?: string;
  readonly contract: string;
  readonly ticks: number;
  readonly tickMs: number;
  readonly agents: readonly AgentResultRow[];
}

export interface AgentFeed {
  readonly sessions: readonly LiveSession[];
  /** Net-worth samples per session id. */
  readonly worthByAgent: Readonly<Record<string, readonly NetWorthSample[]>>;
  readonly results: AgentRunResult | null;
  readonly updatedAt: Date | null;
  readonly error: string | null;
}

const EMPTY: AgentFeed = { sessions: [], worthByAgent: {}, results: null, updatedAt: null, error: null };

/** Agent ids double as file names — mirror the runner's conservative charset. */
const SAFE_ID = /^[a-z0-9_-]{1,32}$/;

async function fetchJson(url: string, signal: AbortSignal): Promise<unknown | undefined> {
  const response = await fetch(url, { signal });
  if (!response.ok) return undefined; // 404 = not written yet
  return (await response.json()) as unknown;
}

async function fetchText(url: string, signal: AbortSignal): Promise<string | null> {
  const response = await fetch(url, { signal });
  if (!response.ok) return null;
  return await response.text();
}

/** Parse one agent's net-worth JSONL (tolerates a torn trailing line). */
export function parseNetWorthSamples(text: string): NetWorthSample[] {
  const out: NetWorthSample[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as NetWorthSample;
      if (typeof parsed?.ts === 'number' && typeof parsed?.worthA === 'number') out.push(parsed);
    } catch {
      // torn line from a concurrent writer — skip
    }
  }
  return out;
}

/** Polls /history/agents/* (live.json, <id>.jsonl, results.json). */
export function useAgentFeed(pollMs = 2000): AgentFeed {
  const [feed, setFeed] = useState<AgentFeed>(EMPTY);
  const activeRef = useRef(true);

  const load = useCallback(async (signal: AbortSignal) => {
    try {
      const liveRaw = await fetchJson(historyUrl('history/agents/live.json'), signal);
      if (signal.aborted) return;
      const sessions = Array.isArray((liveRaw as { sessions?: unknown } | undefined)?.sessions)
        ? ((liveRaw as { sessions: LiveSession[] }).sessions.filter((s) => typeof s?.id === 'string' && SAFE_ID.test(s.id)))
        : [];
      const [worth, resultsRaw] = await Promise.all([
        Promise.all(
          sessions.map(async (session) => {
            const text = await fetchText(historyUrl(`history/agents/${session.id}.jsonl`), signal);
            return [session.id, text ? parseNetWorthSamples(text) : []] as const;
          }),
        ),
        fetchJson(historyUrl('history/agents/results.json'), signal),
      ]);
      if (signal.aborted) return;
      const worthByAgent: Record<string, readonly NetWorthSample[]> = Object.fromEntries(worth);
      const results =
        resultsRaw && typeof resultsRaw === 'object' && Array.isArray((resultsRaw as AgentRunResult).agents)
          ? (resultsRaw as AgentRunResult)
          : null;
      setFeed({ sessions, worthByAgent, results, updatedAt: new Date(), error: null });
    } catch (error) {
      if (signal.aborted) return;
      setFeed((prev) => ({ ...prev, error: String(error) }));
    }
  }, []);

  useEffect(() => {
    activeRef.current = true;
    const controller = new AbortController();
    const timer = setInterval(() => {
      if (activeRef.current) void load(controller.signal);
    }, pollMs);
    void load(controller.signal);
    return () => {
      activeRef.current = false;
      controller.abort();
      clearInterval(timer);
    };
  }, [load, pollMs]);

  return feed;
}
