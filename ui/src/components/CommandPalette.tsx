/** Ctrl+K command palette: navigate, copy, rescan, switch networks. */

import { useEffect, useMemo, useRef, useState } from 'react';
import { NETWORK_LABEL, NETWORK_OPTIONS, networkLabel, pickNetwork, storedNetworkId } from '../lib/config';
import type { Tab } from './TabNav';

export interface PaletteItem {
  readonly id: string;
  readonly label: string;
  /** Small right-side hint (group, state). */
  readonly hint?: string;
  readonly run?: () => void;
}

export interface PaletteActions {
  readonly tab: Tab | null;
  readonly onTab?: (tab: Tab) => void;
  readonly onHome?: () => void;
  readonly availableTabs?: readonly Tab[];
  readonly copied: boolean;
  readonly onCopyContract?: () => void;
  readonly onRescan: () => void;
  readonly connected: boolean;
}

const TAB_LABELS: Record<Tab, string> = {
  swap: 'Swap',
  pools: 'Pools',
  liquidity: 'Liquidity',
  mint: 'Mint',
  chart: 'Chart',
  agents: 'Agents',
};

const TAB_SECTIONS: Record<Tab, string> = {
  swap: 'Trade',
  liquidity: 'Trade',
  pools: 'Manage',
  mint: 'Manage',
  chart: 'Insights',
  agents: 'Insights',
};

/** ORDER-subsequence fuzzy match (chars in order, case-insensitive). */
function matches(query: string, text: string): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  let at = 0;
  for (const ch of q) {
    at = t.indexOf(ch, at);
    if (at === -1) return false;
    at += 1;
  }
  return true;
}

/** Window-level hotkey wiring (Ctrl/Cmd + K). */
export function usePaletteHotkey(setOpen: (open: boolean) => void): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && (event.key === 'k' || event.key === 'K')) {
        event.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setOpen]);
}

function buildItems(actions: PaletteActions): PaletteItem[] {
  const items: PaletteItem[] = [];
  const tabs = actions.availableTabs ?? (['swap', 'pools', 'liquidity', 'mint', 'chart', 'agents'] as Tab[]);
  if (actions.onTab) {
    for (const t of tabs) {
      items.push({
        id: `tab:${t}`,
        label: TAB_LABELS[t],
        hint: actions.tab === t ? `${TAB_SECTIONS[t]} · current` : TAB_SECTIONS[t],
        run: () => actions.onTab?.(t),
      });
    }
  }
  if (actions.onHome) {
    items.push({ id: 'home', label: 'Go to landing', hint: 'Explore', run: actions.onHome });
  }
  if (actions.onCopyContract) {
    items.push({ id: 'copy', label: 'Copy pool contract', hint: actions.copied ? '✓ copied' : 'pool', run: actions.onCopyContract });
  }
  items.push({ id: 'rescan', label: 'Rescan wallets', hint: 'wallet', run: actions.onRescan });

  const stored = storedNetworkId();
  const currentLabel = networkLabel(stored ?? NETWORK_LABEL).toLowerCase();
  for (const opt of NETWORK_OPTIONS) {
    if (!opt.enabled) continue;
    const isCurrent = opt.label.toLowerCase() === currentLabel;
    items.push({
      id: `net:${opt.id}`,
      label: `Switch network → ${opt.label.toLowerCase()}`,
      hint: isCurrent ? 'current' : 'reload',
      run: isCurrent ? undefined : () => pickNetwork(opt.id),
    });
  }
  return items;
}

export function CommandPalette({ open, onClose, actions }: { open: boolean; onClose: () => void; actions: PaletteActions }) {
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const allItems = useMemo(() => buildItems(actions), [actions]);
  const runnable = useMemo(
    () => allItems.filter((item) => item.run !== undefined && matches(query, item.label)),
    [allItems, query],
  );

  // Reset state on each open; focus the input.
  useEffect(() => {
    if (open) {
      setQuery('');
      setCursor(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const clampedCursor = Math.min(cursor, Math.max(runnable.length - 1, 0));

  const select = (item: PaletteItem) => {
    if (!item.run) return;
    item.run();
    onClose();
  };

  const onInputKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      onClose();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setCursor((c) => Math.min(c + 1, runnable.length - 1));
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setCursor((c) => Math.max(c - 1, 0));
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      select(runnable[clampedCursor] as PaletteItem);
    }
  };

  if (!open) return null;
  return (
    <div className="palette-overlay" onClick={onClose} data-testid="palette-overlay">
      <div
        className="palette"
        role="dialog"
        aria-label="Command palette"
        onClick={(event) => event.stopPropagation()}
        data-testid="palette"
      >
        <input
          ref={inputRef}
          className="palette-input"
          placeholder="Search sections and commands…"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setCursor(0);
          }}
          onKeyDown={onInputKeyDown}
          data-testid="palette-input"
        />
        {!runnable.length && <div className="palette-empty">No matching commands</div>}
        <ul className="palette-list">
          {runnable.map((item, index) => (
            <li
              key={item.id}
              className={index === clampedCursor ? 'palette-item active' : 'palette-item'}
              onClick={() => select(item)}
              data-testid={`palette-${item.id.replace(/[^a-z0-9]/gi, '-')}`}
            >
              <span>{item.label}</span>
              {item.hint && <span className="palette-hint">{item.hint}</span>}
            </li>
          ))}
        </ul>
        <div className="palette-foot">
          <span><kbd>↑↓</kbd> navigate</span>
          <span><kbd>↵</kbd> select</span>
          <span><kbd>esc</kbd> close</span>
        </div>
      </div>
    </div>
  );
}
