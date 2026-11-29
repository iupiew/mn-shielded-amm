/**
 * `history/agents/live.json` — the running-session registry the web UI's
 * Agents tab polls. Updated on session start/stop and heartbeated with live
 * counters while the agent ticks, so the UI can discover agent ids and show
 * progress *before* the end-of-run `results.json` exists.
 *
 * Cross-process safety: every read-modify-write runs under a mkdir lock
 * (file-lock.ts), so multiple named agent processes can share one registry
 * without clobbering each other's entries.
 * @module
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withFileLock } from './file-lock.js';

export interface LiveSessionEntry {
  readonly id: string;
  /** Display name (charts/markers); defaults to the id when absent. */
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

export interface LiveSessionsFile {
  readonly updatedTs: number;
  readonly sessions: LiveSessionEntry[];
}

const EMPTY: LiveSessionsFile = { updatedTs: 0, sessions: [] };

export class LiveSessions {
  private readonly filePath: string;
  private readonly lockPath: string;

  constructor(historyDir: string) {
    this.filePath = join(historyDir, 'agents', 'live.json');
    this.lockPath = join(historyDir, 'agents', '.live.lock');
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

  /** Run a read-modify-write under the cross-process lock. */
  private async mutate(fn: (file: LiveSessionsFile) => LiveSessionsFile): Promise<void> {
    await withFileLock(this.lockPath, async () => {
      const file = await this.read();
      await this.write(fn(file));
    });
  }

  /** Add or replace the entry for this session id. */
  async upsert(entry: LiveSessionEntry): Promise<void> {
    await this.mutate((file) => ({
      updatedTs: Date.now(),
      sessions: [...file.sessions.filter((s) => s.id !== entry.id), entry],
    }));
  }

  /** Merge heartbeat counters into the session's entry (no-op if absent). */
  async heartbeat(
    id: string,
    patch: Pick<LiveSessionEntry, 'ticks' | 'swaps' | 'faucets' | 'errors' | 'lastDecision'>,
  ): Promise<void> {
    await this.mutate((file) => ({
      updatedTs: Date.now(),
      sessions: file.sessions.map((s) => (s.id === id ? { ...s, ...patch, heartbeatTs: Date.now() } : s)),
    }));
  }

  /** Mark the session stopped (keeps it visible until the file is rotated). */
  async markStopped(id: string): Promise<void> {
    await this.mutate((file) => ({
      updatedTs: Date.now(),
      sessions: file.sessions.map((s) =>
        s.id === id ? { ...s, status: 'stopped' as const, stoppedTs: new Date().toISOString() } : s,
      ),
    }));
  }
}
