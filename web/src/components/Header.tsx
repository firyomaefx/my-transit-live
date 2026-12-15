import { Brand } from "./Brand";

export function Header() {
  return (
    <header className="site-header">
      <div className="nav-shell">
        <Brand />
        <nav className="primary-nav" aria-label="Primary">
          <a href="#live-board">Live board</a>
          <a href="#scorecard">Scorecard</a>
        </nav>
        <div className="nav-meta" aria-label="Data source status">
          <span className="nav-beacon" aria-hidden="true" />
          <span className="nav-meta-text">
            <span className="nav-meta-long">
              Open data <span className="nav-meta-sep" aria-hidden="true">/</span> data.gov.my
            </span>
            <span className="nav-meta-short">Open data</span>
          </span>
        </div>
      </div>
    </header>
  );
}
