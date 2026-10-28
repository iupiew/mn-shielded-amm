import { truncHex } from '../lib/format';
import { type BrowserAmm, type WalletInfo } from '../lib/wallet';

export interface HeaderPool {
  readonly name: string;
  readonly contract: string;
}

interface HeaderProps {
  readonly amm: BrowserAmm | null;
  readonly connecting: boolean;
  readonly elapsed: number;
  readonly wallets: WalletInfo[];
  /** Selected pool chip — connected view only (`null` hides it). */
  readonly pool: HeaderPool | null;
  readonly copied: boolean;
  /** Network label to display (wallet-reported once connected, else the picked one). */
  readonly network: string;
  /** True when the wallet reports a network different from the picked connect target. */
  readonly networkMismatch?: boolean;
  readonly onRescan: () => void;
  readonly onCopyContract: () => void;
  /** Brand click → landing. */
  readonly onHome?: () => void;
  /** Watch-only session (no wallet expected) — the empty-wallet chip goes muted instead of red. */
  readonly watchMode?: boolean;
}

export function Header({ amm, connecting, elapsed, wallets, pool, copied, network, networkMismatch, onRescan, onCopyContract, onHome, watchMode }: HeaderProps) {
  const walletChip = (() => {
    if (connecting) {
      return (
        <div className="chip muted" data-testid="connecting-badge">
          <span className="spinner" />
          Connecting…{elapsed > 0 ? ` · ${elapsed}s` : ''}
        </div>
      );
    }
    if (amm) {
      return (
        <div className="chip" data-testid="wallet-chip" title={`rdns: ${amm.wallet.rdns} · apiVersion: ${amm.wallet.apiVersion}`}>
          <span className="dot dot-green" />
          {amm.wallet.name}
        </div>
      );
    }
    if (wallets.length > 0) {
      return (
        <div className="chip muted" data-testid="wallets-detected">
          {wallets.length} wallet{wallets.length > 1 ? 's' : ''} detected
        </div>
      );
    }
    if (watchMode) {
      return (
        <div className="chip muted" data-testid="watch-only-chip" title="History-fed demo view — no wallet attached">
          <span className="dot dot-amber" />
          watch-only
        </div>
      );
    }
    return (
      <button className="chip chip-error" onClick={onRescan} data-testid="no-wallets-chip" title="Rescan window.midnight">
        <span className="dot dot-red" />
        No wallet — rescan
      </button>
    );
  })();

  return (
    <header className="header">
      <div className="brand">
        <button
          type="button"
          onClick={onHome}
          title="Back to the landing page"
          data-testid="brand-home"
          className="flex cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-base font-semibold text-inherit font-[inherit]"
        >
          <span className="brand-mark">◈</span>
          <span className="brand-name">Midnight AMM</span>
        </button>
      </div>
      <div className="header-right">
        <div
          className={`chip muted chip-net-${network}`}
          title={networkMismatch ? `Wallet reports ${network} — connect target differs` : `Midnight network: ${network}`}
          data-testid="network-chip"
        >
          {network}
          {networkMismatch && (
            <span className="badge badge-amber" data-testid="network-mismatch">
              mismatch
            </span>
          )}
        </div>
        {pool && (
          <button
            className="chip chip-contract"
            onClick={onCopyContract}
            title={`Copy contract address: ${pool.contract}`}
            data-testid="copy-contract"
          >
            <span className="pool-chip-name">{pool.name}</span>
            <span className="mono">{truncHex(pool.contract, 12, 8)}</span>
            <span>{copied ? '✓' : '⎘'}</span>
          </button>
        )}
        {walletChip}
      </div>
    </header>
  );
}
