import { CONTRACT_ADDRESS, NETWORK_OPTIONS, networkLabel, type NetworkOption, type WalletInfo } from '../lib/wallet';
import { truncHex } from '../lib/format';

interface ConnectScreenProps {
  readonly wallets: WalletInfo[];
  readonly connecting: boolean;
  readonly elapsed: number;
  readonly walletScanError: string | null;
  readonly copied: boolean;
  readonly selectedNetwork: string;
  readonly onSelectNetwork: (networkId: string) => void;
  readonly onConnect: (walletKey: string) => void;
  readonly onRescan: () => void;
  readonly onCopyContract: () => void;
}

/** Pre-connect screen: network picker + wallet discovery + connect. Rendered by App below the header. */
export function ConnectScreen({
  wallets,
  connecting,
  elapsed,
  walletScanError,
  copied,
  selectedNetwork,
  onSelectNetwork,
  onConnect,
  onRescan,
  onCopyContract,
}: ConnectScreenProps) {
  const selectedLabel = networkLabel(selectedNetwork);
  return (
    <>
      <main className="layout layout-center">
        <section className="card card-connect" data-testid="connect-card">
          <div className="card-head">
            <h2>Connect a Midnight wallet</h2>
          </div>
          <div className="network-picker" role="radiogroup" aria-label="Network" data-testid="network-picker">
            {NETWORK_OPTIONS.map((option: NetworkOption) => (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={selectedNetwork === option.id}
                className={`network-option${selectedNetwork === option.id ? ' active' : ''}`}
                disabled={!option.enabled || connecting}
                onClick={() => onSelectNetwork(option.id)}
                data-testid={`network-option-${option.id}`}
                title={option.enabled ? `Connect on ${option.label}` : 'Mainnet is not available yet'}
              >
                {option.label}
              </button>
            ))}
          </div>
          {connecting ? (
            <div className="empty">
              <span className="spinner" />
              <p>
                Connecting to the deployed pool on {selectedLabel} — fetching contract state and
                deriving pool colors locally (no proving needed).
              </p>
              {elapsed > 0 && (
                <p className="dim small" data-testid="connect-elapsed">
                  {elapsed}s elapsed — still fetching contract state.
                </p>
              )}
            </div>
          ) : wallets.length === 0 ? (
            <div className="empty" data-testid="no-wallets">
              <p>{walletScanError ?? 'No Midnight wallet detected yet.'}</p>
              <p className="dim small">
                {selectedNetwork === 'undeployed'
                  ? 'Install a localnet-capable Midnight wallet (e.g. Lace — https://lace.io — with its network set to Undeployed; 1AM is preprod-only), create or unlock a wallet, then reload. Scanning '
                  : 'Install the 1AM extension (https://1am.xyz), create or unlock a wallet, then reload. Scanning '}
                <code>window.midnight</code> every 500&nbsp;ms…
              </p>
              <button className="btn btn-secondary" onClick={onRescan} data-testid="rescan-btn">
                Rescan
              </button>
            </div>
          ) : (
            <>
              <div className="wallet-list" data-testid="wallet-list">
                {wallets.map((w) => {
                  const incompatible = selectedNetwork === 'undeployed' && w.rdns === 'com.midnight.1am';
                  return (
                    <div className="wallet-row" key={w.key}>
                      <div className="wallet-meta">
                        <span className="wallet-name">{w.name}</span>
                        <span className="dim small">
                          {w.rdns} · api {w.apiVersion}
                        </span>
                        {incompatible && (
                          <span className="badge badge-amber" data-testid="wallet-incompatible">
                            preprod only
                          </span>
                        )}
                      </div>
                      <button
                        className="btn btn-primary"
                        onClick={() => onConnect(w.key)}
                        disabled={incompatible}
                        data-testid="connect-wallet"
                        title={incompatible ? `${w.name} cannot connect to ${selectedLabel}` : `Connect ${w.name}`}
                      >
                        Connect
                      </button>
                    </div>
                  );
                })}
              </div>
              <p className="dim small">
                Connecting reads the deployed pool contract on {selectedLabel} locally (colors derived,
                reserves and pause flag from state). Owner-only circuits (pause/unpause) require the deployer wallet.
              </p>
            </>
          )}
          <div className="card-foot">
            <span className="dim small">
              contract <span className="mono">{truncHex(CONTRACT_ADDRESS, 12, 8)}</span>
            </span>
            <button className="btn btn-ghost btn-sm" onClick={onCopyContract} data-testid="copy-contract">
              {copied ? '✓ copied' : 'Copy address'}
            </button>
          </div>
        </section>
      </main>

      <footer className="footer">
        <span>
          Shielded constant-product AMM · all logic in <code>api/</code> · {selectedLabel}
        </span>
      </footer>
    </>
  );
}
