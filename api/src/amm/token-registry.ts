/**
 * Node-side loader for the token registry (`tokens.json`), mirroring the pool
 * registry's file conventions. File location: `AMM_TOKENS_FILE` env var, else
 * `<cwd>/tokens.json`. Pure metadata — nothing here touches chain state.
 * @module
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseTokenRegistry, type ColorHex, type TokenMeta } from './token-core.js';

/** Registry file path: `AMM_TOKENS_FILE` or `<cwd>/tokens.json`. */
export function tokenRegistryPath(): string {
  return process.env.AMM_TOKENS_FILE ?? resolve(process.cwd(), 'tokens.json');
}

/**
 * Load the token registry as a color → meta map. A missing file reads as
 * empty (every consumer falls back to A/B labels); unreadable JSON is
 * tolerated the same way — display metadata must never break a command.
 */
export function loadTokens(path: string = tokenRegistryPath()): Record<ColorHex, TokenMeta> {
  if (!existsSync(path)) return {};
  try {
    return parseTokenRegistry(readFileSync(path, 'utf8'));
  } catch {
    return {};
  }
}
