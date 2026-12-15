import type { ReactNode } from "react";
import {
  formatDurationShort,
  formatRelative,
  pluralize,
} from "../lib/formatting";
import type { FeedSnapshot } from "../lib/types";
import { AlertIcon, CheckIcon, ChevronDownIcon, InfoIcon } from "./Icons";

interface QualityNoticesProps {
  snapshot: FeedSnapshot;
  nowSeconds: number;
  staleAfterSeconds: number;
  futureSkewSeconds: number;
}

interface Notice {
  key: string;
  tone: "warn" | "danger" | "info";
  title: string;
  body: ReactNode;
}

export function QualityNotices({ snapshot, nowSeconds, staleAfterSeconds, futureSkewSeconds }: QualityNoticesProps) {
  const { vehicles, stats } = snapshot;
  const futureCount = vehicles.filter((vehicle) => vehicle.quality_flags.includes("future_timestamp")).length;
  const unknownGeoCount = vehicles.filter((vehicle) => vehicle.geo_status === "unknown").length;
  const missingTimestampCount = vehicles.filter((vehicle) => vehicle.quality_flags.includes("missing_timestamp")).length;
  const notices: Notice[] = [];

  if (snapshot.feed_timestamp === null) {
    notices.push({
      key: "feed-timestamp-missing",
      tone: "warn",
      title: "The feed did not declare a header timestamp",
      body: "Freshness checks still use each vehicle's own report time, but the snapshot generation time is unknown.",
    });
  } else {
    const feedAge = nowSeconds - snapshot.feed_timestamp;
    if (feedAge > staleAfterSeconds) {
      notices.push({
        key: "feed-timestamp-old",
        tone: "warn",
        title: `Feed header is ${formatRelative(snapshot.feed_timestamp, nowSeconds * 1000)}`,
        body: `The snapshot's header timestamp is older than ${formatDurationShort(staleAfterSeconds)}. Treat every position here as delayed.`,
      });
    }
  }

  if (stats.stale > 0) {
    notices.push({
      key: "stale",
      tone: "warn",
      title: `${pluralize(stats.stale, "vehicle")} flagged stale`,
      body: (
        <>
          {missingTimestampCount > 0
            ? `${missingTimestampCount} reported no timestamp; the rest are older than ${formatDurationShort(staleAfterSeconds)}. `
            : `The report timestamp is older than ${formatDurationShort(staleAfterSeconds)}. `}
          Stale vehicles stay visible but are excluded from the in-service count.
        </>
      ),
    });
  }

  if (stats.invalid_geo > 0) {
    notices.push({
      key: "out-of-bounds",
      tone: "danger",
      title: `${pluralize(stats.invalid_geo, "vehicle")} outside the provisional service area`,
      body: "The reported position falls outside the configured service envelope. These vehicles stay visible for transparency but are excluded from the in-service count.",
    });
  }

  if (unknownGeoCount > 0) {
    notices.push({
      key: "unknown-geo",
      tone: "warn",
      title: `${pluralize(unknownGeoCount, "vehicle")} could not be boundary-checked`,
      body: "No service-area envelope was available, so these positions are treated as not geo-valid and excluded from the in-service count.",
    });
  }

  if (futureCount > 0) {
    notices.push({
      key: "future",
      tone: "warn",
      title: `${pluralize(futureCount, "vehicle")} with a timestamp more than ${formatDurationShort(futureSkewSeconds)} ahead`,
      body: "A report timestamp further in the future than the allowed clock skew is treated as suspect and excluded from the in-service count.",
    });
  }

  const allClear = notices.length === 0;

  return (
    <div className="quality-notices">
      {allClear ? (
        <div className="notice notice--clear">
          <span className="notice-icon" aria-hidden="true">
            <CheckIcon size={19} />
          </span>
          <div className="notice-copy">
            <p className="notice-title">
              {stats.emitted_vehicles === 0
                ? "Feed is fresh and clean — no vehicles were reported in this snapshot"
                : `${pluralize(stats.emitted_vehicles, "position")} checked: fresh, inside the service area, and eligible`}
            </p>
          </div>
        </div>
      ) : (
        <ul className="notice-stack" aria-label="Feed quality warnings">
          {notices.map((notice) => (
            <li key={notice.key} className={`notice notice--${notice.tone}`}>
              <span className="notice-icon" aria-hidden="true">
                {notice.tone === "info" ? <InfoIcon size={19} /> : <AlertIcon size={19} />}
              </span>
              <div className="notice-copy">
                <p className="notice-title">{notice.title}</p>
                <p className="notice-body">{notice.body}</p>
              </div>
            </li>
          ))}
        </ul>
      )}

      {snapshot.issues.length > 0 && (
        <details className="skipped">
          <summary>
            <span>
              <span className="skipped-count">{snapshot.issues.length}</span>
              {pluralize(snapshot.issues.length, "record")} skipped during decoding
            </span>
            <span className="skipped-chevron" aria-hidden="true">
              <ChevronDownIcon size={17} />
            </span>
          </summary>
          <ul className="skipped-list">
            {snapshot.issues.map((issue, index) => (
              <li key={`${issue.endpoint_id ?? "feed"}:${issue.entity_index ?? "x"}:${issue.code}:${index}`}>
                <span className="skipped-code">
                  {issue.endpoint_id ? `${issue.endpoint_id} · ` : ""}
                  {issue.entity_index !== null ? `record ${issue.entity_index + 1}` : issue.code}
                </span>
                <span className="skipped-message">{issue.message}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
