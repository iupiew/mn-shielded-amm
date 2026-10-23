/**
 * `history/agents/live.json` — the running-session registry the web UI's
 * Agents tab polls. Updated on session start/stop and heartbeated with live
 * counters while the agent ticks, so the UI can discover agent ids and show
 * progress *before* the end-of-run `results.json` exists.
 *
 * Single-writer semantics: one agent process owns its entries. Read-modify-
 * write preserves other processes' entries, but concurrent writers racing on
 * the same file can still clobber each other — fine for the demo (one
 * session, or one orchestrator owning all three).
 * @module
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface LiveSessionEntry {
  readonly id: string;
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

export interface LiveSessionsFile {
  readonly updatedTs: number;
  readonly sessions: LiveSessionEntry[];
}

const EMPTY: LiveSessionsFile = { updatedTs: 0, sessions: [] };

export class LiveSessions {
  private readonly filePath: string;

  constructor(historyDir: string) {
    this.filePath = join(historyDir, 'agents', 'live.json');
  }

  private async read(): Promise<LiveSessionsFile> {
    try {
      const parsed = JSON.parse(await readFile(this.filePath, 'utf8')) as LiveSessionsFile;
      return Array.isArray(parsed.sessions) ? parsed : EMPTY;
    } catch {
      return EMPTY; // missing/unreadable = empty registry
    }
  }

  private async write(file: LiveSessionsFile): Promise<void> {
    await mkdir(join(this.filePath, '..'), { recursive: true });
    await writeFile(this.filePath, `${JSON.stringify({ ...file, updatedTs: Date.now() }, null, 2)}\n`, 'utf8');
  }

  /** Add or replace the entry for this session id. */
  async upsert(entry: LiveSessionEntry): Promise<void> {
    const file = await this.read();
    const sessions = file.sessions.filter((s) => s.id !== entry.id);
    sessions.push(entry);
    await this.write({ updatedTs: Date.now(), sessions });
  }

  /** Merge heartbeat counters into the session's entry (no-op if absent). */
  async heartbeat(
    id: string,
    patch: Pick<LiveSessionEntry, 'ticks' | 'swaps' | 'faucets' | 'errors' | 'lastDecision'>,
  ): Promise<void> {
    const file = await this.read();
    const sessions = file.sessions.map((s) => (s.id === id ? { ...s, ...patch, heartbeatTs: Date.now() } : s));
    await this.write({ updatedTs: Date.now(), sessions });
  }

  /** Mark the session stopped (keeps it visible until the file is rotated). */
  async markStopped(id: string): Promise<void> {
    const file = await this.read();
    const sessions = file.sessions.map((s) =>
      s.id === id ? { ...s, status: 'stopped' as const, stoppedTs: new Date().toISOString() } : s,
    );
    await this.write({ updatedTs: Date.now(), sessions });
  }
}
