/** MinSwap-style top bar: brand, grouped nav, search (Ctrl+K), network, wallet. */

import { useEffect, useRef, useState } from 'react';
import { truncHex } from '../lib/format';
import { type BrowserAmm, type WalletInfo } from '../lib/wallet';
import { CommandPalette, usePaletteHotkey, type PaletteActions } from './CommandPalette';
import { NetworkSwitcher } from './NetworkSwitcher';
import type { Tab } from './TabNav';

export interface HeaderPool {
	readonly name: string;
	readonly contract: string;
}

interface NavEntry {
	readonly id: Tab;
	readonly label: string;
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
	/** Dashboard nav wiring (`null` view: nav links route through `onLaunch` if provided). */
	readonly tab?: Tab | null;
	readonly onTab?: (tab: Tab) => void;
	readonly availableTabs?: readonly Tab[];
	/** Provided on the connect/landing views: nav clicks first enter the app view. */
	readonly onLaunch?: () => void;
}

const NAV_GROUPS: readonly { readonly name: string; readonly entries: readonly NavEntry[] }[] = [
	{ name: 'Trade', entries: [{ id: 'swap', label: 'Swap' }, { id: 'liquidity', label: 'Liquidity' }] },
	{ name: 'Manage', entries: [{ id: 'mint', label: 'Mint' }, { id: 'pools', label: 'Pools' }] },
	{ name: 'Insights', entries: [{ id: 'chart', label: 'Chart' }, { id: 'agents', label: 'Agents' }] },
];

function NavDropdown({
	group,
	currentTab,
	disabled,
	visible,
	onNavigate,
}: {
	readonly group: (typeof NAV_GROUPS)[number];
	readonly currentTab: Tab | null;
	readonly disabled: boolean;
	/** Tabs in this group the caller will handle (`undefined` = all). */
	readonly visible: readonly Tab[] | undefined;
	readonly onNavigate: (tab: Tab) => void;
}) {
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

	const entries = visible ? group.entries.filter((entry) => visible.includes(entry.id)) : group.entries;
	const activeHere = entries.some((entry) => entry.id === currentTab);
	if (!entries.length) return null;
	return (
		<div className="nav-group" ref={rootRef}>
			<button
				type="button"
				className={`nav-trigger${activeHere ? ' active' : ''}`}
				onClick={() => setOpen((o) => !o)}
				disabled={disabled}
				data-testid={`nav-${group.name.toLowerCase()}`}
			>
				{group.name}
				<span className="nav-caret">▾</span>
			</button>
			{open && (
				<div className="nav-dropdown" role="menu">
					{entries.map((entry) => (
						<button
							key={entry.id}
							type="button"
							role="menuitem"
							className={`nav-item${entry.id === currentTab ? ' current' : ''}`}
							onClick={() => {
								setOpen(false);
								onNavigate(entry.id);
							}}
							data-testid={`nav-item-${entry.id}`}
						>
							<span>{entry.label}</span>
							{entry.id === currentTab && <span className="nav-hint">✓</span>}
						</button>
					))}
				</div>
			)}
		</div>
	);
}

export function Header({
	amm,
	connecting,
	elapsed,
	wallets,
	pool,
	copied,
	network,
	networkMismatch,
	onRescan,
	onCopyContract,
	onHome,
	watchMode,
	tab,
	onTab,
	availableTabs,
	onLaunch,
}: HeaderProps) {
	const [paletteOpen, setPaletteOpen] = useState(false);
	usePaletteHotkey(setPaletteOpen);

	/** Nav routing: free dashboard → onTab; else fall back to entering the app. */
	const navigate = (dest: Tab) => {
		if (onTab) onTab(dest);
		else onLaunch?.();
	};
	const palette: PaletteActions = {
		tab: tab ?? null,
		onTab: onTab ? navigate : undefined,
		onHome,
		availableTabs,
		copied,
		onCopyContract,
		onRescan,
		connected: amm !== null,
	};

	const searchButton = (
		<button type="button" className="chip nav-search" onClick={() => setPaletteOpen(true)} data-testid="palette-open" title="Search — Ctrl+K">
			<span aria-hidden>⌕</span>
			Search<span className="kbd-hint">Ctrl K</span>
		</button>
	);

	const walletChip = (() => {
		if (connecting) {
			return (
				<button type="button" className="chip btn-connect" onClick={onRescan} data-testid="connecting-badge" title="Wallet connect in progress — click to rescan window.midnight">
					<span className="spinner" />
					Connecting…{elapsed > 0 ? ` · ${elapsed}s` : ''}
				</button>
			);
		}
		if (amm) {
			return (
				<div className="chip chip-wallet" data-testid="wallet-chip" title={`rdns: ${amm.wallet.rdns} · apiVersion: ${amm.wallet.apiVersion}`}>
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
			<button className="chip btn-connect" onClick={onRescan} data-testid="no-wallets-chip" title="Rescan window.midnight">
				<span className="dot dot-red" />
				Connect
			</button>
		);
	})();

	return (
		<header className="mnsx-header">
			<div className="brand">
				<button
					type="button"
					onClick={onHome}
					title="Back to the landing page"
					data-testid="brand-home"
					className="brand-btn"
				>
					<img className="brand-logo" width="34" height="34" src="/logo.svg" alt="" />
				</button>
			</div>
			<nav className="mnsx-nav" aria-label="Sections">
				{NAV_GROUPS.map((group) => (
					<NavDropdown
						key={group.name}
						group={group}
						currentTab={tab ?? null}
						disabled={!onTab && !onLaunch}
						visible={availableTabs}
						onNavigate={navigate}
					/>
				))}
			</nav>
			<div className="header-right">
				{searchButton}
				<NetworkSwitcher network={network} networkMismatch={networkMismatch} />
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
			<CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} actions={palette} />
		</header>
	);
}
