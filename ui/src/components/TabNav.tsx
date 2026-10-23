export type Tab = 'swap' | 'pools' | 'liquidity' | 'mint' | 'chart' | 'agents';

const TABS: readonly { readonly id: Tab; readonly label: string }[] = [
  { id: 'swap', label: 'Swap' },
  { id: 'pools', label: 'Pools' },
  { id: 'liquidity', label: 'Liquidity' },
  { id: 'mint', label: 'Mint' },
  { id: 'chart', label: 'Chart' },
  { id: 'agents', label: 'Agents' },
];

interface TabNavProps {
  readonly tab: Tab;
  readonly onTab: (tab: Tab) => void;
  readonly disabled: boolean;
  /** Subset of tabs to show (default: all) — watch mode renders chart + agents only. */
  readonly tabs?: readonly Tab[];
}

export function TabNav({ tab, onTab, disabled, tabs }: TabNavProps) {
  const visible = tabs ? TABS.filter((entry) => tabs.includes(entry.id)) : TABS;
  return (
    <nav className="tab-nav" role="tablist" aria-label="Sections">
      {visible.map((entry) => (
        <button
          key={entry.id}
          role="tab"
          aria-selected={tab === entry.id}
          className={`tab-btn ${tab === entry.id ? 'active' : ''}`}
          onClick={() => onTab(entry.id)}
          disabled={disabled}
          data-testid={`tab-${entry.id}`}
        >
          {entry.label}
        </button>
      ))}
    </nav>
  );
}
