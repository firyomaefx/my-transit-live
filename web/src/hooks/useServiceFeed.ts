import { useCallback, useEffect, useRef, useState } from "react";
import type { ServiceConfig } from "../config/feeds";
import { isLiveService } from "../config/feeds";
import {
  MIN_MANUAL_GAP_MS,
  REQUEST_TIMEOUT_MS,
  SEQUENTIAL_ENDPOINT_GAP_MS,
} from "../lib/settings";
import {
  FeedFetchError,
  fetchServiceFeed,
  isAbortError,
  type EndpointFailure,
  type EndpointFailureKind,
} from "../lib/transport";
import type { FeedSnapshot } from "../lib/types";

export interface FeedErrorInfo {
  title: string;
  message: string;
  failures: EndpointFailure[];
  retryAfterSeconds: number | null;
}

export interface ServiceFeedState {
  snapshot: FeedSnapshot | null;
  /** Endpoints that failed while the rest of a multi-operator service still succeeded. */
  failures: EndpointFailure[];
  /** Set when the most recent attempt failed completely. A previous good snapshot may still be shown. */
  error: FeedErrorInfo | null;
  isRefreshing: boolean;
  lastAttemptAt: number | null;
  nowMs: number;
  refresh: () => void;
  /** Time until a manual refresh is allowed again (rate-limit quiet period). */
  cooldownRemainingMs: number;
  /** Time until the next automatic check is due (includes provider Retry-After when present). */
  nextRefreshInMs: number;
}

export interface UseServiceFeedOptions {
  refreshMs: number;
  staleAfterSeconds: number;
  futureSkewSeconds: number;
  timeoutMs?: number;
  gapMs?: number;
}

function titleForKind(kind: EndpointFailureKind): string {
  switch (kind) {
    case "timeout":
      return "The feed timed out";
    case "decode":
      return "Unexpected response from data.gov.my";
    case "network":
      return "Couldn't reach data.gov.my";
    case "http":
      return "The feed source returned an error";
    default:
      return "The feed could not be loaded";
  }
}

/** Turn raw endpoint failures into one honest, human-readable explanation. Never invents data. */
export function describeFeedFailures(failures: EndpointFailure[]): FeedErrorInfo {
  if (failures.length === 0) {
    return {
      title: "The feed could not be loaded",
      message: "No response was received from data.gov.my. The board will try again automatically.",
      failures: [],
      retryAfterSeconds: null,
    };
  }

  const first = failures[0];
  const retryAfterSeconds =
    failures
      .map((failure) => failure.retry_after_seconds)
      .filter((value): value is number => typeof value === "number" && value > 0)
      .sort((a, b) => b - a)[0] ?? null;

  if (failures.length > 1) {
    const isRateLimit = failures.some((failure) => failure.status === 429);
    return {
      title: isRateLimit ? "data.gov.my is rate-limiting requests" : "All operator feeds are unavailable",
      message: failures.map((failure) => `${failure.endpoint_id}: ${failure.message}`).join(" "),
      failures,
      retryAfterSeconds,
    };
  }

  if (first.status === 429) {
    return {
      title: "data.gov.my is rate-limiting requests",
      message: first.message,
      failures,
      retryAfterSeconds,
    };
  }

  return {
    title: titleForKind(first.kind),
    message: first.message,
    failures,
    retryAfterSeconds,
  };
}

/**
 * Owns the selected service's feed lifecycle:
 *  - exactly one 1-second timer drives both the relative-time clock and the
 *    automatic network refresh (which fires no more often than `refreshMs`),
 *  - a manual refresh is rate-limited by the same 30-second quiet period,
 *  - switching services/unmounting aborts in-flight requests,
 *  - the last good snapshot is kept if a later refresh fails.
 */
export function useServiceFeed(service: ServiceConfig, options: UseServiceFeedOptions): ServiceFeedState {
  const {
    refreshMs,
    staleAfterSeconds,
    futureSkewSeconds,
    timeoutMs = REQUEST_TIMEOUT_MS,
    gapMs = SEQUENTIAL_ENDPOINT_GAP_MS,
  } = options;
  const live = isLiveService(service);

  const [snapshot, setSnapshot] = useState<FeedSnapshot | null>(null);
  const [failures, setFailures] = useState<EndpointFailure[]>([]);
  const [error, setError] = useState<FeedErrorInfo | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(live);
  const [lastAttemptAt, setLastAttemptAt] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const runRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!live) return;

    let disposed = false;
    const controller = new AbortController();
    let inFlight = false;
    let lastStarted = 0;
    let retryUntil = 0;
    let hasSnapshot = false;

    const run = async (): Promise<void> => {
      if (disposed || inFlight) return;
      const started = Date.now();
      if (lastStarted !== 0 && started - lastStarted < MIN_MANUAL_GAP_MS) return;
      if (started < retryUntil) return;

      lastStarted = started;
      inFlight = true;
      setIsRefreshing(true);
      setLastAttemptAt(started);
      setNowMs(started);

      try {
        const result = await fetchServiceFeed(service, {
          signal: controller.signal,
          now: Date.now,
          timeoutMs,
          gapMs,
          staleAfterSeconds,
          futureSkewSeconds,
        });
        if (disposed) return;
        hasSnapshot = true;
        retryUntil = 0;
        setSnapshot(result.snapshot);
        setFailures(result.failures);
        setError(null);
      } catch (caught) {
        if (disposed || isAbortError(caught)) return;
        const attemptFailures: EndpointFailure[] =
          caught instanceof FeedFetchError
            ? caught.failures
            : [
                {
                  url: "",
                  endpoint_id: service.id,
                  kind: "network",
                  message: "The feed could not be loaded in this browser.",
                },
              ];
        const info = describeFeedFailures(attemptFailures);
        setError(info);
        if (!hasSnapshot) {
          setFailures(attemptFailures);
        } else {
          // A total refresh failure is surfaced by the error banner; drop stale partial-failure notices.
          setFailures([]);
        }
        if (info.retryAfterSeconds) {
          retryUntil = Math.max(retryUntil, Date.now() + info.retryAfterSeconds * 1000);
        }
      } finally {
        if (!disposed) {
          inFlight = false;
          setIsRefreshing(false);
          setNowMs(Date.now());
        }
      }
    };

    const manual = (): void => {
      const now = Date.now();
      const manualDue = lastStarted === 0 ? 0 : lastStarted + MIN_MANUAL_GAP_MS;
      if (now >= manualDue && now >= retryUntil) {
        void run();
      }
    };
    runRef.current = manual;

    void run();

    const timer = window.setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      const nextAuto = Math.max(lastStarted === 0 ? 0 : lastStarted + refreshMs, retryUntil);
      if (now >= nextAuto) {
        void run();
      }
    }, 1000);

    return () => {
      disposed = true;
      window.clearInterval(timer);
      controller.abort();
      if (runRef.current === manual) runRef.current = null;
    };
  }, [service, live, refreshMs, timeoutMs, gapMs, staleAfterSeconds, futureSkewSeconds]);

  const refresh = useCallback(() => {
    runRef.current?.();
  }, []);

  const elapsedSinceAttempt = lastAttemptAt === null ? 0 : Math.max(0, nowMs - lastAttemptAt);
  const retryAfterMs = error?.retryAfterSeconds ? error.retryAfterSeconds * 1000 : 0;
  const cooldownRemainingMs =
    lastAttemptAt === null ? 0 : Math.max(0, Math.max(MIN_MANUAL_GAP_MS, retryAfterMs) - elapsedSinceAttempt);
  const nextRefreshInMs =
    lastAttemptAt === null ? refreshMs : Math.max(0, Math.max(refreshMs, retryAfterMs) - elapsedSinceAttempt);

  return {
    snapshot,
    failures,
    error,
    isRefreshing,
    lastAttemptAt,
    nowMs,
    refresh,
    cooldownRemainingMs,
    nextRefreshInMs,
  };
}
