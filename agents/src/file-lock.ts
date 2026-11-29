/**
 * Cross-process mutex built on atomic `mkdir` (Node has no flock API).
 *
 * Used to serialize proves across separate agent processes (each preprod
 * prove peaks ~1.6 GB — stacked proves OOM the host) and to guard
 * read-modify-write file updates (live.json).
 * @module
 */

import { mkdir, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';

export interface FileLockOptions {
  /** Give up after this long. Default 30s (prove waits can be minutes — callers pass bigger). */
  readonly timeoutMs?: number;
  /** Locks older than this are considered abandoned and stolen. Default 10min. */
  readonly staleMs?: number;
  /** Poll interval while waiting. Default 500ms. */
  readonly pollMs?: number;
}

/** Run `fn` while holding an exclusive lock at `lockPath` (a directory). */
export async function withFileLock<T>(lockPath: string, fn: () => Promise<T>, opts: FileLockOptions = {}): Promise<T> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const staleMs = opts.staleMs ?? 600_000;
  const pollMs = opts.pollMs ?? 500;
  const deadline = Date.now() + timeoutMs;

  await mkdir(dirname(lockPath), { recursive: true });
  for (;;) {
    try {
      await mkdir(lockPath); // atomic: first writer wins, everyone else EEXIST
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      // Steal locks from crashed holders.
      try {
        const info = await stat(lockPath);
        if (Date.now() - info.mtimeMs > staleMs) {
          await rm(lockPath, { recursive: true, force: true });
          continue;
        }
      } catch {
        continue; // vanished between mkdir and stat — retry immediately
      }
      if (Date.now() > deadline) throw new Error(`timed out waiting for lock: ${lockPath}`);
      await new Promise((r) => setTimeout(r, pollMs));
    }
  }
  try {
    return await fn();
  } finally {
    await rm(lockPath, { recursive: true, force: true }).catch(() => undefined);
  }
}
