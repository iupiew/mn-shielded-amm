/** Header network dropdown: pick → persist (localStorage) → full app re-init via reload. */

import { useEffect, useRef, useState } from 'react';
import { NETWORK_OPTIONS, pickNetwork } from '../lib/config';

interface NetworkSwitcherProps {
  /** Display label for the trigger (the selected/active network). */
  readonly network: string;
  readonly networkMismatch?: boolean;
}

export function NetworkSwitcher({ network, networkMismatch }: NetworkSwitcherProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  // Click-outside close.
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);

  const current = network.toLowerCase();
  return (
    <div className="nav-group" ref={rootRef}>
      <button
        type="button"
        className={`chip nav-trigger chip-net-${network.toLowerCase()}`}
        onClick={() => setOpen((o) => !o)}
        title={networkMismatch ? `Wallet reports ${network} — connect target differs` : `Midnight network: ${network}`}
        data-testid="network-chip"
      >
        <span className="dot dot-green" />
        {network}
        {networkMismatch && <span className="badge badge-amber" data-testid="network-mismatch">mismatch</span>}
        <span className="nav-caret">▾</span>
      </button>
      {open && (
        <div className="nav-dropdown" role="menu" data-testid="network-menu">
          {NETWORK_OPTIONS.map((opt) => {
            const isCurrent = opt.label.toLowerCase() === current;
            return (
              <button
                key={opt.id}
                type="button"
                role="menuitem"
                className={`nav-item${opt.enabled ? '' : ' disabled'}${isCurrent ? ' current' : ''}`}
                disabled={!opt.enabled}
                onClick={() => {
                  setOpen(false);
                  pickNetwork(opt.id);
                }}
                title={opt.enabled ? `Reload the app on ${opt.label}` : 'Not supported yet'}
              >
                <span>{opt.label}</span>
                {isCurrent && <span className="nav-hint">✓</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
