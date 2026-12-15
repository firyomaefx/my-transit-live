import { useCallback, useMemo, useState, type KeyboardEvent } from "react";
import {
  apiConfig,
  isLiveService,
  modeLabel,
  serviceDisplayName,
  type ServiceConfig,
} from "../config/feeds";
import { useServiceFeed, type FeedErrorInfo } from "../hooks/useServiceFeed";
import { refreshSnapshotFreshness } from "../lib/enrichment";
import {
  formatClock,
  formatDateTime,
  formatDurationShort,
  formatInterval,
  formatRelative,
  pluralize,
} from "../lib/formatting";
import { mapStyleUrl, refreshIntervalMs } from "../lib/settings";
import type { VehicleObservation } from "../lib/types";
import {
  AlertIcon,
  ArrowUpRightIcon,
  BusIcon,
  CheckIcon,
  ClockIcon,
  ExternalIcon,
  ListIcon,
  MapIcon,
  RailIcon,
  RotateIcon,
} from "./Icons";
import MapView from "./MapView";
import { QualityNotices } from "./QualityNotices";
import { VehicleList } from "./VehicleList";

const EMPTY_VEHICLES: VehicleObservation[] = [];

interface ServiceBoardProps {
  service: ServiceConfig;
  onSelectService: (id: string) => void;
}

export function ServiceBoard({ service, onSelectService }: ServiceBoardProps) {
  if (!isLiveService(service)) {
    return <ScheduleOnlyBoard service={service} onSelectService={onSelectService} />;
  }
  return <LiveBoard service={service} />;
}

function ModeBadge({ service }: { service: ServiceConfig }) {
  const isRail = service.mode.toUpperCase() === "RAIL";
  return (
    <span className={`mode-badge ${isRail ? "mode-badge--rail" : "mode-badge--bus"}`} aria-hidden="true">
      {isRail ? <RailIcon size={23} /> : <BusIcon size={23} />}
    </span>
  );
}

function BoardHeading({
  service,
  statusTone,
  statusLabel,
}: {
  service: ServiceConfig;
  statusTone: "live" | "warn" | "danger" | "muted" | "static";
  statusLabel: string;
}) {
  return (
    <div className="board-title-wrap">
      <ModeBadge service={service} />
      <div>
        <div className="board-kicker">
          <span>Now viewing</span>
          <span className={`status-pill status-pill--${statusTone}`}>
            <span className="status-pill-dot" aria-hidden="true" />
            {statusLabel}
          </span>
        </div>
        <h2 className="board-title" id="board-title">
          {serviceDisplayName(service)}
        </h2>
        <p className="board-sub">
          {service.city}
          <span className="meta-dot" aria-hidden="true" />
          {service.region}
          <span className="meta-dot" aria-hidden="true" />
          {modeLabel(service.mode)}
        </p>
      </div>
    </div>
  );
}

function ScheduleSketch() {
  return (
    <svg className="schedule-sketch" viewBox="0 0 360 220" fill="none" aria-hidden="true">
      <path d="M28 170c46-68 90-86 142-56s88 30 162-44" stroke="#dfd6c4" strokeWidth="2" strokeDasharray="2 8" strokeLinecap="round" />
      <path d="M32 174c42-30 82-34 122-10s86 32 146 2" stroke="#24493a" strokeOpacity="0.32" strokeWidth="3" strokeLinecap="round" />
      <path d="M42 92c53 6 82 42 132 48 48 6 84-32 142-38" stroke="#ff6b3d" strokeOpacity="0.45" strokeWidth="3.5" strokeLinecap="round" />
      {[
        [60, 139],
        [122, 130],
        [192, 144],
        [262, 126],
        [318, 102],
      ].map(([cx, cy]) => (
        <g key={`${cx}-${cy}`}>
          <circle cx={cx} cy={cy} r="10" fill="#f9f5ec" stroke="#b8b09f" strokeWidth="1.6" />
          <circle cx={cx} cy={cy} r="3.2" fill="#c2b9a8" />
        </g>
      ))}
      <circle cx="180" cy="90" r="44" fill="#f0eadc" />
      <circle cx="180" cy="90" r="44" stroke="#d7cdb9" strokeWidth="1.4" strokeDasharray="4 6" />
      <path d="M180 65v25l16 10" stroke="#5b665f" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ScheduleOnlyBoard({
  service,
  onSelectService,
}: {
  service: ServiceConfig;
  onSelectService: (id: string) => void;
}) {
  return (
    <article className="board-shell" aria-labelledby="board-title">
      <div className="board-core">
        <header className="board-head">
          <BoardHeading service={service} statusTone="static" statusLabel="Schedules only" />
          <div className="updated-block updated-block--static">
            <span className="updated-label">Live positions</span>
            <span className="updated-time updated-time--static">Not published</span>
            <span className="updated-sub">No realtime vehicle feed</span>
          </div>
        </header>

        <div className="schedule-state">
          <div className="schedule-art">
            <ScheduleSketch />
          </div>
          <div className="schedule-copy">
            <p className="eyebrow-mini">No realtime feed for this service</p>
            <h3>{serviceDisplayName(service)} is schedules-only on data.gov.my.</h3>
            <p>
              Its registry entry has no realtime vehicle-position URL, so this dashboard doesn&rsquo;t request one — and
              it won&rsquo;t invent live positions to fill the space.
            </p>
            <p>
              Static timetable data is available from the source. To watch vehicles move, choose a service marked{" "}
              <strong>Live</strong> in the network index.
            </p>
            <div className="schedule-actions">
              <button type="button" className="btn-primary btn-primary--small" onClick={() => onSelectService("ktmb")}>
                <span>See KTMB live</span>
                <span className="btn-icon-circle" aria-hidden="true">
                  <ArrowUpRightIcon size={16} />
                </span>
              </button>
              <a className="text-link" href={service.static_url} target="_blank" rel="noopener noreferrer">
                Static GTFS source
                <ExternalIcon size={15} />
              </a>
            </div>
          </div>
        </div>

        <div className="board-footnote">
          <span>{service.attribution}</span>
          <span>No live data is requested for schedules-only services.</span>
        </div>
      </div>
    </article>
  );
}

function FeedErrorState({
  error,
  isRefreshing,
  cooldownRemainingMs,
  nextRefreshInMs,
  refreshMs,
  onRetry,
}: {
  error: FeedErrorInfo;
  isRefreshing: boolean;
  cooldownRemainingMs: number;
  nextRefreshInMs: number;
  refreshMs: number;
  onRetry: () => void;
}) {
  const retryInSeconds = Math.ceil(cooldownRemainingMs / 1000);
  const autoRetrySeconds = Math.max(1, Math.ceil(nextRefreshInMs / 1000));
  const canRetry = !isRefreshing && cooldownRemainingMs <= 0;

  return (
    <div className="feed-error" role="alert">
      <span className="feed-error-icon" aria-hidden="true">
        <AlertIcon size={26} />
      </span>
      <div className="feed-error-copy">
        <p className="eyebrow-mini">Feed unavailable</p>
        <h3 className="feed-error-title">{error.title}</h3>
        <p className="feed-error-message">{error.message}</p>
        <p className="feed-error-note">
          No positions are shown because the first snapshot hasn&rsquo;t loaded yet. This board won&rsquo;t substitute
          sample data for a live feed. It retries automatically every {formatInterval(refreshMs)}.
        </p>
        <div className="feed-error-actions">
          <button
            type="button"
            className="btn-primary btn-primary--small"
            onClick={onRetry}
            disabled={!canRetry}
          >
            <span>
              {isRefreshing ? "Trying…" : retryInSeconds > 0 ? `Try again in ${retryInSeconds}s` : "Try again"}
            </span>
            <span className="btn-icon-circle" aria-hidden="true">
              <RotateIcon size={16} className={isRefreshing ? "spin" : ""} />
            </span>
          </button>
          <span className="retry-note">
            <ClockIcon size={15} /> Next automatic attempt in {autoRetrySeconds}s
          </span>
        </div>
      </div>
    </div>
  );
}

function LiveBoard({ service }: { service: ServiceConfig }) {
  const feed = useServiceFeed(service, {
    refreshMs: refreshIntervalMs,
    staleAfterSeconds: apiConfig.stale_after_seconds,
    futureSkewSeconds: apiConfig.future_skew_seconds,
  });

  // Start with the accessible roster so the initial render does not pay for the
  // MapLibre GL runtime before the rider asks to see the map. The Map tab loads
  // its chunk on demand; map failure always leaves this roster available.
  const [view, setView] = useState<"map" | "list">("list");
  const [mapFailure, setMapFailure] = useState<string | null>(null);
  const [mapAttempt, setMapAttempt] = useState(0);

  const thresholds = useMemo(
    () => ({
      staleAfterSeconds: apiConfig.stale_after_seconds,
      futureSkewSeconds: apiConfig.future_skew_seconds,
    }),
    [],
  );
  const nowSeconds = Math.floor(feed.nowMs / 1000);
  const liveSnapshot = useMemo(
    () => (feed.snapshot ? refreshSnapshotFreshness(feed.snapshot, nowSeconds, thresholds) : null),
    [feed.snapshot, nowSeconds, thresholds],
  );

  const handleMapFailure = useCallback((reason: string) => {
    setMapFailure(reason);
    setView("list");
  }, []);

  const retryMap = useCallback(() => {
    setMapFailure(null);
    setMapAttempt((attempt) => attempt + 1);
    setView("map");
  }, []);

  const chooseView = useCallback(
    (next: "map" | "list") => {
      if (next === "map" && mapFailure) {
        setMapFailure(null);
        setMapAttempt((attempt) => attempt + 1);
      }
      setView(next);
    },
    [mapFailure],
  );

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    let next: "map" | "list";
    if (event.key === "Home") next = "map";
    else if (event.key === "End") next = "list";
    else next = view === "map" ? "list" : "map";
    chooseView(next);
    const targetId = next === "map" ? "tab-map" : "tab-list";
    window.setTimeout(() => document.getElementById(targetId)?.focus(), 0);
  };

  const snapshot = liveSnapshot;
  const initialLoading = snapshot === null && feed.error === null;
  const initialError = snapshot === null && feed.error !== null;
  const nowForFeed = nowSeconds;
  const feedFresh =
    snapshot !== null &&
    snapshot.feed_timestamp !== null &&
    nowForFeed - snapshot.feed_timestamp <= apiConfig.stale_after_seconds;
  const statusTone = initialError
    ? "danger"
    : feed.error
      ? "warn"
      : initialLoading
        ? "muted"
        : feedFresh
          ? "live"
          : "warn";
  const statusLabel = initialError
    ? "Offline"
    : feed.error
      ? "Reconnecting"
      : initialLoading
        ? "Connecting"
        : feedFresh
          ? "Live feed"
          : "Stale feed";

  const updatedTitle = snapshot ? formatDateTime(snapshot.feed_timestamp ?? snapshot.fetched_at) : undefined;
  const updatedIso =
    snapshot && snapshot.feed_timestamp !== null
      ? new Date(snapshot.feed_timestamp * 1000).toISOString()
      : undefined;
  const canRefresh = !feed.isRefreshing && feed.cooldownRemainingMs <= 0;
  const refreshTitle = feed.isRefreshing
    ? "Refreshing the feed…"
    : feed.cooldownRemainingMs > 0
      ? `Refresh available in ${Math.ceil(feed.cooldownRemainingMs / 1000)}s — the board waits at least 30 seconds between requests`
      : "Refresh this feed now";
  const autoCheckText = feed.isRefreshing
    ? "Refreshing feed…"
    : `Auto-check in ${Math.max(0, Math.ceil(feed.nextRefreshInMs / 1000))}s`;
  const stableVehicles = snapshot?.vehicles ?? EMPTY_VEHICLES;

  return (
    <article className="board-shell" aria-labelledby="board-title">
      <div className="board-core" aria-busy={initialLoading}>
        <header className="board-head">
          <BoardHeading service={service} statusTone={statusTone} statusLabel={statusLabel} />

          <div className="board-actions">
            <div className="updated-block">
              <span className="updated-label">Last updated</span>
              {snapshot ? (
                snapshot.feed_timestamp !== null ? (
                  <time className="updated-time" dateTime={updatedIso} title={updatedTitle}>
                    {formatClock(snapshot.feed_timestamp)}
                  </time>
                ) : (
                  <span className="updated-time updated-time--static" title="The feed header has no valid timestamp">
                    Not declared
                  </span>
                )
              ) : (
                <span className="updated-time updated-time--muted">
                  {initialError ? "Unavailable" : "Checking…"}
                </span>
              )}
              <span className="updated-sub">
                {snapshot
                  ? snapshot.feed_timestamp !== null
                    ? `${formatRelative(snapshot.feed_timestamp, feed.nowMs)} · checked ${formatClock(snapshot.fetched_at, { seconds: true })}`
                    : `Checked ${formatClock(snapshot.fetched_at, { seconds: true })}`
                  : initialError
                    ? "Waiting for a successful response"
                    : "Connecting to data.gov.my"}
              </span>
            </div>

            <button
              type="button"
              className="btn-refresh"
              onClick={feed.refresh}
              disabled={!canRefresh}
              title={refreshTitle}
              aria-label={feed.isRefreshing ? "Refreshing feed" : "Refresh feed now"}
            >
              <span className="btn-refresh-label">{feed.isRefreshing ? "Checking" : "Refresh"}</span>
              <span className="btn-refresh-icon" aria-hidden="true">
                <RotateIcon size={17} className={feed.isRefreshing ? "spin" : ""} />
              </span>
            </button>
          </div>
        </header>

        <p className="sr-only" role="status" aria-live="polite">
          {snapshot
            ? `Feed updated: ${pluralize(snapshot.stats.emitted_vehicles, "vehicle")} reported, ${pluralize(snapshot.stats.eligible, "vehicle")} in service.`
            : feed.error
              ? `Feed unavailable: ${feed.error.title}.`
              : "Connecting to the feed."}
        </p>

        {initialError && feed.error ? (
          <FeedErrorState
            error={feed.error}
            isRefreshing={feed.isRefreshing}
            cooldownRemainingMs={feed.cooldownRemainingMs}
            nextRefreshInMs={feed.nextRefreshInMs}
            refreshMs={refreshIntervalMs}
            onRetry={feed.refresh}
          />
        ) : (
          <>
            <div className="stat-grid" role="group" aria-label="Snapshot counts" aria-busy={initialLoading}>
              <div className="stat stat--primary">
                <span className="stat-label">
                  <span className="stat-live-dot" aria-hidden="true" />
                  In service
                </span>
                <span className="stat-value">{snapshot ? snapshot.stats.eligible : "—"}</span>
                <span className="stat-note">Fresh and inside the service area</span>
              </div>
              <div className="stat">
                <span className="stat-label">Tracked</span>
                <span className="stat-value">{snapshot ? snapshot.stats.emitted_vehicles : "—"}</span>
                <span className="stat-note">{pluralize(snapshot?.stats.emitted_vehicles ?? 0, "vehicle")} in this snapshot</span>
              </div>
              <div className="stat stat--warn">
                <span className="stat-label">Stale</span>
                <span className="stat-value">{snapshot ? snapshot.stats.stale : "—"}</span>
                <span className="stat-note">
                  Older than {formatDurationShort(apiConfig.stale_after_seconds)} or missing timestamp
                </span>
              </div>
              <div className="stat stat--danger">
                <span className="stat-label">Out of bounds</span>
                <span className="stat-value">{snapshot ? snapshot.stats.invalid_geo : "—"}</span>
                <span className="stat-note">Outside the provisional service envelope</span>
              </div>
            </div>

            <div className="quality-area">
              {feed.error && snapshot && (
                <div className="notice notice--danger notice--refresh" role="alert">
                  <span className="notice-icon" aria-hidden="true">
                    <AlertIcon size={19} />
                  </span>
                  <div className="notice-copy">
                    <p className="notice-title">Refresh delayed — showing the last good snapshot</p>
                    <p className="notice-body">
                      {feed.error.title}: {feed.error.message} Last successful check was{" "}
                      {formatClock(snapshot.fetched_at, { seconds: true })}. The board keeps this snapshot visible and
                      will keep retrying automatically.
                    </p>
                  </div>
                </div>
              )}
              {!feed.error && feed.failures.length > 0 && snapshot && (
                <div className="notice notice--warn notice--refresh" role="status">
                  <span className="notice-icon" aria-hidden="true">
                    <AlertIcon size={19} />
                  </span>
                  <div className="notice-copy">
                    <p className="notice-title">
                      Partial update — {feed.failures.length} of {service.realtime_urls.length} operator feeds
                      unavailable
                    </p>
                    <p className="notice-body">
                      {feed.failures.map((failure) => `${failure.endpoint_id}: ${failure.message}`).join(" ")} The
                      other operator&rsquo;s positions are shown and quality-checked normally.
                    </p>
                  </div>
                </div>
              )}
              {snapshot && (
                <QualityNotices
                  snapshot={snapshot}
                  nowSeconds={nowSeconds}
                  staleAfterSeconds={apiConfig.stale_after_seconds}
                  futureSkewSeconds={apiConfig.future_skew_seconds}
                />
              )}
            </div>

            <div className="view-toolbar">
              <div className="tabs" role="tablist" aria-label="Vehicle display">
                <button
                  type="button"
                  role="tab"
                  id="tab-map"
                  className={`tab ${view === "map" ? "is-active" : ""}`}
                  aria-selected={view === "map"}
                  aria-controls="board-panel"
                  tabIndex={view === "map" ? 0 : -1}
                  onClick={() => chooseView("map")}
                  onKeyDown={handleTabKeyDown}
                >
                  <MapIcon size={17} />
                  Map
                </button>
                <button
                  type="button"
                  role="tab"
                  id="tab-list"
                  className={`tab ${view === "list" ? "is-active" : ""}`}
                  aria-selected={view === "list"}
                  aria-controls="board-panel"
                  tabIndex={view === "list" ? 0 : -1}
                  onClick={() => chooseView("list")}
                  onKeyDown={handleTabKeyDown}
                >
                  <ListIcon size={17} />
                  List
                  {snapshot && <span className="tab-count">{snapshot.vehicles.length}</span>}
                </button>
              </div>
              <p className="board-auto-note" aria-live="off">
                <span className={`auto-dot ${feed.isRefreshing ? "is-busy" : ""}`} aria-hidden="true" />
                {autoCheckText}
                <span className="auto-sep" aria-hidden="true" />
                Every {formatInterval(refreshIntervalMs)}
              </p>
            </div>

            <div
              id="board-panel"
              className="board-panel"
              role="tabpanel"
              aria-labelledby={view === "map" ? "tab-map" : "tab-list"}
              tabIndex={0}
            >
              {mapFailure && view === "list" && (
                <div className="notice notice--info map-fallback" role="status">
                  <span className="notice-icon" aria-hidden="true">
                    <MapIcon size={19} />
                  </span>
                  <div className="notice-copy">
                    <p className="notice-title">Map unavailable — showing the list instead</p>
                    <p className="notice-body">{mapFailure}</p>
                  </div>
                  <button type="button" className="btn-inline" onClick={retryMap}>
                    Retry map
                    <ArrowUpRightIcon size={15} />
                  </button>
                </div>
              )}

              {view === "map" ? (
                <MapView
                  key={`${service.id}:${mapAttempt}`}
                  service={service}
                  vehicles={stableVehicles}
                  styleUrl={mapStyleUrl}
                  isFeedLoading={snapshot === null}
                  onFailure={handleMapFailure}
                />
              ) : snapshot ? (
                <VehicleList vehicles={snapshot.vehicles} nowMs={feed.nowMs} />
              ) : (
                <div className="board-loading" role="status">
                  <span className="mini-spinner" aria-hidden="true" />
                  <p className="board-loading-title">Fetching the latest snapshot…</p>
                  <p className="board-loading-note">
                    Only {serviceDisplayName(service)} is being requested from data.gov.my.
                  </p>
                </div>
              )}
            </div>

            <div className="board-footnote">
              <span>{service.attribution}</span>
              <span>
                <CheckIcon size={14} /> Checked {feed.lastAttemptAt ? formatClock(Math.floor(feed.lastAttemptAt / 1000), { seconds: true }) : "—"} ·
                no key required
              </span>
            </div>
          </>
        )}
      </div>
    </article>
  );
}
