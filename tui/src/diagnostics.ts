/**
 * Captured console diagnostics — api/ logs operational detail via console.*
 * (prove retries, serve lifecycle, segment balances). Ink renders by writing
 * to stdout, so raw console output interleaves and garbles the screen.
 * installDiagnostics() reroutes console.* into a redacted ring buffer (shown
 * in the Logs pane) and tees every line to logs/tui-<date>.log so failures
 * survive after quit.
 * @module
 */

import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { useSyncExternalStore } from 'react';
import { redact } from './format.js';

export type DiagLevel = 'debug' | 'info' | 'warn' | 'error';

export interface DiagEntry {
  readonly id: number;
  readonly at: number;
  readonly level: DiagLevel;
  readonly message: string;
}

const MAX_ENTRIES = 500;
const MAX_LINE = 400;
/** Longest hex run we redact in place (addresses, tx ids, keys, commitments). */
const HEX_RE = /[0-9a-fA-F]{20,}/g;

let entries: DiagEntry[] = [];
let nextId = 0;
let teePath: string | undefined;
let installed = false;
const listeners = new Set<() => void>();

const originals = {
  log: console.log,
  info: console.info,
  debug: console.debug,
  warn: console.warn,
  error: console.error,
};

/** Format console args: strings pass through, Errors unwrap, objects JSON (bigint-safe). */
function formatArgs(args: readonly unknown[]): string {
  return args
    .map((arg) => {
      if (typeof arg === 'string') return arg;
      if (arg instanceof Error) return arg.stack ?? arg.message;
      try {
        return JSON.stringify(arg, (_key, value: unknown) =>
          typeof value === 'bigint' ? value.toString() : value,
        ) ?? String(arg);
      } catch {
        return String(arg);
      }
    })
    .join(' ');
}

/** Redact long hex runs, then cap line length (segment dumps get huge). */
function sanitize(line: string): string {
  const redacted = line.replace(HEX_RE, (hex) => redact(hex));
  return redacted.length > MAX_LINE ? `${redacted.slice(0, MAX_LINE - 1)}…` : redacted;
}

function push(level: DiagLevel, args: readonly unknown[]): void {
  const message = sanitize(formatArgs(args));
  entries = [{ id: ++nextId, at: Date.now(), level, message }, ...entries].slice(0, MAX_ENTRIES);
  if (teePath) {
    try {
      const stamp = new Date().toISOString();
      appendFileSync(teePath, `${stamp} ${level.toUpperCase().padEnd(5)} ${message}\n`);
    } catch {
      // logging must never take the app down
    }
  }
  for (const listener of listeners) listener();
}

/** Subscribe to buffer changes (React useSyncExternalStore). */
export function subscribeDiagnostics(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Current buffer, newest first. */
export function getDiagnostics(): readonly DiagEntry[] {
  return entries;
}

/** React view over the buffer. */
export function useDiagnostics(): readonly DiagEntry[] {
  return useSyncExternalStore(subscribeDiagnostics, getDiagnostics, getDiagnostics);
}

/** Reroute console.* into the buffer; tee to logs/tui-<date>.log. Idempotent. */
export function installDiagnostics(): void {
  if (installed) return;
  installed = true;
  const dir = process.env.AMM_TUI_LOG_DIR ?? 'logs';
  try {
    mkdirSync(dir, { recursive: true });
    teePath = join(dir, `tui-${new Date().toISOString().slice(0, 10)}.log`);
    appendFileSync(teePath, `--- mn-amm-tui ${new Date().toISOString()} pid ${process.pid} ---\n`);
  } catch {
    teePath = undefined;
  }
  console.log = (...args: unknown[]) => push('info', args);
  console.info = (...args: unknown[]) => push('info', args);
  console.debug = (...args: unknown[]) => push('debug', args);
  console.warn = (...args: unknown[]) => push('warn', args);
  console.error = (...args: unknown[]) => push('error', args);
}

/** Restore real console (fatal path: print to stderr after unmount). */
export function restoreConsole(): void {
  if (!installed) return;
  console.log = originals.log;
  console.info = originals.info;
  console.debug = originals.debug;
  console.warn = originals.warn;
  console.error = originals.error;
}
