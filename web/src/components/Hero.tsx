import { ArrowDownIcon, ArrowUpRightIcon, PulseIcon } from "./Icons";

function RouteSketch() {
  return (
    <svg
      className="route-sketch"
      viewBox="0 0 520 220"
      fill="none"
      role="img"
      aria-label="Abstract route lines and station stops, drawn as a decorative map."
    >
      <defs>
        <linearGradient id="route-warm" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ff8a5f" />
          <stop offset="1" stopColor="#ff5f30" />
        </linearGradient>
        <linearGradient id="route-forest" x1="0" y1="1" x2="1" y2="0">
          <stop offset="0" stopColor="#24493a" />
          <stop offset="1" stopColor="#3f7360" />
        </linearGradient>
      </defs>
      {/* Water-like dashed contour as a quiet geographic cue */}
      <path
        d="M-10 178C52 144 92 182 148 166s96-56 166-32 98 38 146 8 62-38 94-52"
        stroke="#cdd6c8"
        strokeWidth="1.2"
        strokeDasharray="2 7"
        strokeLinecap="round"
      />
      <path
        d="M40 34c46 10 68 43 104 45 31 2 53-12 81-4 29 8 36 37 69 44 45 10 79-24 130-7 27 9 48 26 86 21"
        stroke="url(#route-forest)"
        strokeWidth="6"
        strokeLinecap="round"
      />
      <path
        d="M16 142c52-5 71-34 106-63 28-23 64-31 99-17 29 12 46 43 78 63 45 29 96 33 138 23 34-8 60-26 89-27"
        stroke="url(#route-warm)"
        strokeWidth="5"
        strokeLinecap="round"
      />
      <path
        d="M62 196c52-36 89-38 134-25 42 12 77 29 123 15 48-14 62-55 112-68 34-9 63-3 91-15"
        stroke="#13231d"
        strokeOpacity="0.28"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeDasharray="1 8"
      />
      {/* Outer ring stations on the forest route */}
      {[
        [52, 42],
        [144, 79],
        [225, 75],
        [320, 132],
        [450, 86],
      ].map(([cx, cy], index) => (
        <g key={`forest-${index}`}>
          <circle cx={cx} cy={cy} r="8" fill="#f5efe4" stroke="#24493a" strokeWidth="2.4" />
          <circle cx={cx} cy={cy} r="2.2" fill="#24493a" />
        </g>
      ))}
      {/* Filled signal stations on the warm route */}
      {[
        [52, 128],
        [148, 85],
        [236, 112],
        [318, 124],
        [418, 122],
      ].map(([cx, cy], index) => (
        <circle key={`warm-${index}`} cx={cx} cy={cy} r={index === 2 ? 7 : 5} fill="#ff6b3d" />
      ))}
      {/* Live-looking pulses are purely decorative */}
      <circle cx="236" cy="112" r="16" stroke="#ff6b3d" strokeOpacity="0.32" strokeWidth="1.5" />
      <circle cx="450" cy="86" r="15" stroke="#3f7360" strokeOpacity="0.3" strokeWidth="1.5" />
      <circle cx="148" cy="160" r="4" fill="#13231d" />
      <path d="M148 160v-24" stroke="#13231d" strokeOpacity="0.4" strokeWidth="1.2" />
      <text
        x="158"
        y="158"
        fill="#13231d"
        fillOpacity="0.66"
        fontFamily="ui-monospace, Consolas, monospace"
        fontSize="10"
        letterSpacing="1.5"
      >
        KUL · 06:13
      </text>
    </svg>
  );
}

export function Hero() {
  return (
    <section className="hero" aria-labelledby="hero-title">
      <div className="hero-copy">
        <p className="eyebrow hero-eyebrow">
          <span className="eyebrow-dot" aria-hidden="true" />
          Malaysia · Open transit data
        </p>
        <h1 id="hero-title" className="hero-title">
          The network,
          <br />
          <em>in motion.</em>
        </h1>
        <p className="hero-lede">
          Live vehicle positions from Malaysia&rsquo;s official open-data feeds, read straight from data.gov.my. Pick a
          service, watch it move, and know exactly how fresh each report is.
        </p>
        <div className="hero-actions">
          <a className="btn-primary" href="#live-board">
            <span>Open the live board</span>
            <span className="btn-icon-circle" aria-hidden="true">
              <ArrowDownIcon size={18} />
            </span>
          </a>
          <a className="text-link" href="#how-it-works">
            How it works
            <ArrowUpRightIcon size={15} />
          </a>
        </div>
        <dl className="hero-facts" aria-label="Coverage at a glance">
          <div>
            <dt>Services</dt>
            <dd>14</dd>
          </div>
          <div>
            <dt>Live feeds</dt>
            <dd>13</dd>
          </div>
          <div>
            <dt>API key</dt>
            <dd>Not needed</dd>
          </div>
        </dl>
      </div>

      <div className="hero-art" data-reveal>
        <div className="hero-card-shell">
          <div className="hero-card-core">
            <div className="hero-card-top">
              <div>
                <p className="eyebrow-mini">Direct from source</p>
                <h2 className="hero-card-title">No mirror. No key. No black box.</h2>
              </div>
              <span className="orbit-badge" aria-hidden="true">
                <PulseIcon size={20} />
              </span>
            </div>
            <RouteSketch />
            <ol className="hero-steps" id="how-it-works">
              <li>
                <span className="step-number">01</span>
                <div>
                  <h3>Choose a service</h3>
                  <p>Thirteen live feeds plus one schedules-only network.</p>
                </div>
              </li>
              <li>
                <span className="step-number">02</span>
                <div>
                  <h3>Read it directly</h3>
                  <p>Your browser fetches and decodes the GTFS-Realtime protobuf itself.</p>
                </div>
              </li>
              <li>
                <span className="step-number">03</span>
                <div>
                  <h3>See what holds up</h3>
                  <p>Stale timestamps and out-of-area positions are flagged, not hidden.</p>
                </div>
              </li>
            </ol>
            <div className="hero-card-foot">
              <span>CC BY 4.0 open data</span>
              <span className="dot-separator" aria-hidden="true" />
              <span>Computed in your browser</span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
