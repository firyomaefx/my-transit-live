import { useEffect, useState } from "react";
import { apiConfig, serviceDisplayName, services } from "../config/feeds";
import {
  formatDurationShort,
  formatIsoDateTime,
  formatPercentFromRatio,
  pluralize,
} from "../lib/formatting";
import {
  hasScorecardEvidence,
  parseScorecard,
  type ScorecardService,
  type ScorecardView,
} from "../lib/scorecard";
import { joinBasePath } from "../lib/settings";
import { AlertIcon, ClockIcon, RotateIcon, ShieldIcon } from "./Icons";

type LoadState =
  | { status: "loading" }
  | { status: "ready"; view: ScorecardView }
  | { status: "error"; message: string };

function buildServiceNameLookup(): Map<string, string> {
  return new Map(services.map((service) => [service.id, serviceDisplayName(service)]));
}

function LoadingState() {
  return (
    <div className="scorecard-skeleton" role="status" aria-label="Checking for published scorecard evidence">
      <div className="scorecard-status-row">
        <span className="status-pill status-pill--muted">
          <span className="status-pill-dot" aria-hidden="true" />
          Checking evidence
        </span>
      </div>
      <div className="skeleton-line skeleton-line--title" aria-hidden="true" />
      <div className="skeleton-line skeleton-line--lede" aria-hidden="true" />
      <div className="skeleton-line skeleton-line--short" aria-hidden="true" />
      <div className="skeleton-grid" aria-hidden="true">
        <div className="skeleton-tile" />
        <div className="skeleton-tile" />
        <div className="skeleton-tile" />
      </div>
    </div>
  );
}

function EvidenceProtocol() {
  return (
    <div className="empty-protocol">
      <div className="empty-step">
        <span className="empty-step-number">01</span>
        <h4>Observe</h4>
        <p>Sample live feeds over time and match reported vehicles to scheduled trips.</p>
      </div>
      <div className="empty-step">
        <span className="empty-step-number">02</span>
        <h4>Check the bar</h4>
        <p>Coverage and sample size must clear the configured minimums before the evidence is sufficient.</p>
      </div>
      <div className="empty-step">
        <span className="empty-step-number">03</span>
        <h4>Publish or wait</h4>
        <p>Only measured evidence appears here. Until then, this section stays deliberately blank.</p>
      </div>
    </div>
  );
}

function InsufficientList({ entries }: { entries: ScorecardService[] }) {
  if (entries.length === 0) return null;
  return (
    <div className="insufficient-block">
      <p className="eyebrow-mini">Still gathering evidence</p>
      <ul className="insufficient-list">
        {entries.map((entry) => (
          <li key={entry.id}>
            <div>
              <span className="insufficient-name">{entry.name}</span>
              <span className="insufficient-reason">{entry.reason ?? "Not enough measured evidence yet."}</span>
            </div>
            <span className="status-badge status-badge--muted">Insufficient data</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function MeasuredServiceCard({ service }: { service: ScorecardService }) {
  return (
    <article className="score-card">
      <header className="score-card-head">
        <h4>{service.name}</h4>
        {service.observedDays !== null && (
          <span className="score-window">{pluralize(service.observedDays, "day")} observed</span>
        )}
      </header>
      <dl className="score-metrics">
        {service.metrics.map((metric) => (
          <div key={metric.id} className="score-metric">
            <dt title={metric.hint ?? undefined}>
              {metric.label}
              {metric.hint && <span className="score-hint">{metric.hint}</span>}
            </dt>
            <dd>{metric.display}</dd>
          </div>
        ))}
      </dl>
    </article>
  );
}

function ScorecardContent({ view }: { view: ScorecardView }) {
  const hasEvidence = hasScorecardEvidence(view);

  if (view.status === "empty" || (!hasEvidence && view.services.length === 0)) {
    return (
      <>
        <div className="scorecard-status-row">
          <span className="status-pill status-pill--pending">
            <span className="status-pill-dot" aria-hidden="true" />
            Awaiting evidence
          </span>
          <span className="file-chip">data/index.json</span>
        </div>
        <h3 className="scorecard-heading">
          No scorecard yet. <em>That&rsquo;s deliberate.</em>
        </h3>
        <p className="scorecard-lede">
          {view.message ??
            "No verified scorecard has been published yet. This section stays blank until there is enough measured evidence to say something true."}
        </p>
        <EvidenceProtocol />
        <p className="scorecard-foot">
          <ClockIcon size={15} />
          Generated: {formatIsoDateTime(view.generatedAt)} · No performance claims are made while this file is empty.
        </p>
      </>
    );
  }

  if (!hasEvidence) {
    return (
      <>
        <div className="scorecard-status-row">
          <span className="status-pill status-pill--warn">
            <span className="status-pill-dot" aria-hidden="true" />
            Insufficient evidence
          </span>
          <span className="file-chip">data/index.json</span>
        </div>
        <h3 className="scorecard-heading">
          Not enough measured evidence. <em>So we show nothing.</em>
        </h3>
        <p className="scorecard-lede">
          {view.message ??
            "The scorecard index exists, but no included service has sufficient evidence for a score yet. Rather than overstate a thin sample, every entry below stays unscored."}
        </p>
        <InsufficientList entries={view.services} />
        <p className="scorecard-foot">
          <ClockIcon size={15} />
          Index generated: {formatIsoDateTime(view.generatedAt)} · {pluralize(view.insufficientCount, "service")} awaiting
          sufficient evidence.
        </p>
      </>
    );
  }

  const measured = view.services.filter((service) => service.status === "measured");
  const insufficient = view.services.filter((service) => service.status === "insufficient");

  return (
    <>
      <div className="scorecard-status-row">
        <span className={`status-pill ${view.status === "partial" ? "status-pill--warn" : "status-pill--live"}`}>
          <span className="status-pill-dot" aria-hidden="true" />
          {view.status === "partial" ? "Partially published" : "Evidence published"}
        </span>
        <span className="file-chip">data/index.json</span>
      </div>
      <h3 className="scorecard-heading">
        {view.status === "partial" ? (
          <>
            Where evidence allows. <em>Nothing more.</em>
          </>
        ) : (
          <>
            Measured. <em>Published.</em>
          </>
        )}
      </h3>
      <p className="scorecard-lede">
        {view.message ??
          "Only services with sufficient measured evidence are shown with scores. Services still gathering evidence are listed separately and left unscored."}
      </p>
      <div className="score-grid">
        {measured.map((service) => (
          <MeasuredServiceCard key={service.id} service={service} />
        ))}
      </div>
      <InsufficientList entries={insufficient} />
      <p className="scorecard-foot">
        <ClockIcon size={15} />
        Generated {formatIsoDateTime(view.generatedAt)} · {pluralize(view.measuredCount, "service")} with sufficient
        evidence · {pluralize(view.insufficientCount, "service")} still gathering evidence.
      </p>
    </>
  );
}

export function Scorecard() {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    setState({ status: "loading" });

    const load = async (): Promise<void> => {
      try {
        // Base-aware so the scorecard still resolves on GitHub Pages project sites.
        const url = joinBasePath("data/index.json");
        const response = await fetch(url, { signal: controller.signal, cache: "no-store" });
        if (!response.ok) {
          throw new Error(
            response.status === 404
              ? "The scorecard index was not found at data/index.json."
              : `The scorecard index returned HTTP ${response.status}.`,
          );
        }
        let payload: unknown;
        try {
          payload = await response.json();
        } catch {
          throw new Error("The scorecard index is not valid JSON.");
        }
        const view = parseScorecard(payload, buildServiceNameLookup());
        if (!cancelled) setState({ status: "ready", view });
      } catch (error) {
        if (cancelled || (error instanceof DOMException && error.name === "AbortError")) return;
        setState({
          status: "error",
          message: error instanceof Error ? error.message : "The scorecard index could not be loaded.",
        });
      }
    };

    void load();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [attempt]);

  return (
    <section className="section scorecard-section" id="scorecard" aria-labelledby="scorecard-title">
      <div className="section-head" data-reveal>
        <div>
          <p className="eyebrow">
            <span className="eyebrow-index">02</span> Scorecard
          </p>
          <h2 id="scorecard-title" className="section-title">
            Proof, <em>not promises.</em>
          </h2>
        </div>
        <p className="section-intro">
          A quieter corner for measured evidence. When the data isn&rsquo;t sufficient yet, we say so instead of
          showing a number that looks more certain than it is.
        </p>
      </div>

      <div className="scorecard-grid">
        <div className="scorecard-shell" data-reveal>
          <div className="scorecard-core" aria-live="polite">
            {state.status === "loading" && <LoadingState />}
            {state.status === "error" && (
              <div className="scorecard-error" role="alert">
                <span className="feed-error-icon" aria-hidden="true">
                  <AlertIcon size={25} />
                </span>
                <div>
                  <p className="eyebrow-mini">Scorecard unavailable</p>
                  <h3 className="scorecard-heading">We can&rsquo;t read the evidence file right now.</h3>
                  <p className="scorecard-lede">{state.message}</p>
                  <p className="feed-error-note">
                    No scores or claims are displayed without a readable scorecard index. The live board above works
                    independently.
                  </p>
                  <button type="button" className="btn-inline" onClick={() => setAttempt((value) => value + 1)}>
                    <RotateIcon size={15} />
                    Retry reading the scorecard
                  </button>
                </div>
              </div>
            )}
            {state.status === "ready" && <ScorecardContent view={state.view} />}
          </div>
        </div>

        <aside className="method-shell" data-reveal aria-labelledby="method-title">
          <div className="method-core">
            <p className="eyebrow-mini eyebrow-mini--light">Ground rules</p>
            <h3 id="method-title" className="method-title">
              How this board reads the road.
            </h3>
            <p className="method-lede">
              The warnings and counts above come from thresholds in the public feed registry, applied to each snapshot
              in your browser.
            </p>
            <dl className="method-list">
              <div className="method-item">
                <dt>Stale after</dt>
                <dd>
                  {formatDurationShort(apiConfig.stale_after_seconds)}
                  <span>Older vehicle timestamps, or missing ones, are flagged rather than hidden.</span>
                </dd>
              </div>
              <div className="method-item">
                <dt>Clock-skew tolerance</dt>
                <dd>
                  {formatDurationShort(apiConfig.future_skew_seconds)}
                  <span>A report further ahead than this is treated as suspect.</span>
                </dd>
              </div>
              <div className="method-item">
                <dt>Boundary check</dt>
                <dd>
                  Provisional envelope
                  <span>Each service&rsquo;s bounding box from the feed registry stands in for a formal service area.</span>
                </dd>
              </div>
              <div className="method-item">
                <dt>Configured evidence minimums</dt>
                <dd>
                  {formatPercentFromRatio(apiConfig.minimum_sampling_coverage)} sampling coverage
                  <span>and at least {pluralize(apiConfig.minimum_ewt_headways, "EWT headway")} in the project&rsquo;s API settings.</span>
                </dd>
              </div>
            </dl>
            <p className="method-foot">
              <ShieldIcon size={17} />
              Positions are reported by operators and may be delayed or inaccurate. This is a data-quality window, not
              a journey planner.
            </p>
          </div>
        </aside>
      </div>
    </section>
  );
}
