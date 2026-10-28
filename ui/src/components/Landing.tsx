import { NETWORK_LABEL } from '../lib/wallet';

interface LandingProps {
  readonly ammConnected: boolean;
  readonly onLaunch: () => void;
  readonly onWatch: () => void;
}

const FEATURES = [
  {
    title: 'Shielded by default',
    body: 'The pool contract only ever publishes reserves. Balances, amounts and counterparties stay inside zero-knowledge.',
  },
  {
    title: 'Proofs in your browser',
    body: 'Swaps and liquidity moves are proven client-side and submitted through your own wallet — no custodial relayer, no server-held keys.',
  },
  {
    title: 'Built for agents',
    body: 'The same pool speaks one JSON API to the CLI, the MCP server and the strategy bots — automate against the live pool.',
  },
];

export function Landing({ ammConnected, onLaunch, onWatch }: LandingProps) {
  return (
    <main className="landing">
      <section className="landing-hero">
        <span className={`landing-badge chip-net-${NETWORK_LABEL}`}>Midnight · {NETWORK_LABEL}</span>
        <h1 className="landing-title">
          Trade on a <span className="landing-title-accent">shielded</span> AMM
        </h1>
        <p className="landing-sub">
          A constant-product pool where every swap is a zero-knowledge proof. On-chain state carries
          reserves only — who traded, how much, and when stays private.
        </p>
        <div className="landing-actions">
          <button type="button" className="btn btn-primary btn-lg" onClick={onLaunch} data-testid="launch-dashboard">
            {ammConnected ? 'Open dashboard' : 'Launch dashboard'}
          </button>
          <button type="button" className="btn btn-secondary btn-lg" onClick={onWatch} data-testid="watch-demo">
            Watch live demo
          </button>
        </div>
      </section>

      <section className="landing-features">
        {FEATURES.map((feature) => (
          <div key={feature.title} className="landing-card">
            <h3>{feature.title}</h3>
            <p>{feature.body}</p>
          </div>
        ))}
      </section>
    </main>
  );
}
