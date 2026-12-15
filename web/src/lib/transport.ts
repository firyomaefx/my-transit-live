import { endpointIdFromUrl, FeedDecodeError, decodeVehiclePositions, mergeSnapshots } from "./decode";
import {
  REQUEST_TIMEOUT_MS,
  SEQUENTIAL_ENDPOINT_GAP_MS,
} from "./settings";
import type { FeedSnapshot } from "./types";

export type EndpointFailureKind = "http" | "network" | "decode" | "timeout";

export interface EndpointFailure {
  url: string;
  endpoint_id: string;
  kind: EndpointFailureKind;
  message: string;
  status?: number;
  retry_after_seconds?: number;
}

export interface FeedServiceResult {
  snapshot: FeedSnapshot;
  /** Endpoints that failed while at least one other endpoint for the same service succeeded. */
  failures: EndpointFailure[];
}

/** Thrown when every realtime endpoint for a service failed. */
export class FeedFetchError extends Error {
  readonly failures: EndpointFailure[];

  constructor(failures: EndpointFailure[]) {
    super(failures[0]?.message ?? "The feed could not be loaded.");
    this.name = "FeedFetchError";
    this.failures = failures;
  }
}

/** Minimal shape needed from the registry service, which keeps unit tests independent of the app config. */
export interface FeedTransportService {
  id: string;
  realtime_urls: string[];
  bbox: readonly [number, number, number, number] | null;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface FetchServiceFeedOptions {
  fetchImpl?: FetchLike;
  signal?: AbortSignal;
  /** Milliseconds since epoch. Injected in tests. */
  now?: () => number;
  timeoutMs?: number;
  gapMs?: number;
  staleAfterSeconds?: number;
  futureSkewSeconds?: number;
}

class EndpointError extends Error {
  readonly failure: EndpointFailure;

  constructor(failure: EndpointFailure) {
    super(failure.message);
    this.name = "EndpointError";
    this.failure = failure;
  }
}

function makeAbortError(): Error {
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(makeAbortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(makeAbortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function extractApiDetail(rawText: string): string {
  const text = rawText.trim();
  if (!text) return "";
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && "detail" in parsed) {
      const detail = (parsed as { detail?: unknown }).detail;
      if (typeof detail === "string") return detail.replace(/\s+/g, " ").slice(0, 240);
    }
  } catch {
    // Not JSON — fall through to plain text safety check.
  }
  if (text.startsWith("<")) return "";
  return text.replace(/\s+/g, " ").slice(0, 200);
}

function parseRetryAfterSeconds(headerValue: string | null, detail: string, nowMs: number): number | null {
  if (headerValue) {
    const trimmed = headerValue.trim();
    if (/^\d+$/.test(trimmed)) {
      const seconds = Number(trimmed);
      if (Number.isFinite(seconds) && seconds > 0) return Math.ceil(seconds);
    } else {
      const dateMs = Date.parse(trimmed);
      if (Number.isFinite(dateMs)) {
        const seconds = Math.ceil((dateMs - nowMs) / 1000);
        if (seconds > 0) return seconds;
      }
    }
  }
  const match = /available in\s+(\d+)\s*seconds?/i.exec(detail);
  if (match) {
    const seconds = Number(match[1]);
    if (Number.isFinite(seconds) && seconds > 0) return seconds;
  }
  return null;
}

async function fetchEndpoint(
  service: FeedTransportService,
  url: string,
  settings: {
    fetchImpl: FetchLike;
    outerSignal?: AbortSignal;
    now: () => number;
    timeoutMs: number;
    staleAfterSeconds: number;
    futureSkewSeconds: number;
  },
): Promise<FeedSnapshot> {
  const endpointId = endpointIdFromUrl(url);
  const controller = new AbortController();
  let timedOut = false;
  const timeoutHandle = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, settings.timeoutMs);

  const onOuterAbort = () => controller.abort();
  if (settings.outerSignal) {
    if (settings.outerSignal.aborted) {
      clearTimeout(timeoutHandle);
      throw makeAbortError();
    }
    settings.outerSignal.addEventListener("abort", onOuterAbort, { once: true });
  }

  const fail = (
    kind: EndpointFailureKind,
    message: string,
    extra: Pick<EndpointFailure, "status" | "retry_after_seconds"> = {},
  ): EndpointError =>
    new EndpointError({
      url,
      endpoint_id: endpointId,
      kind,
      message,
      ...extra,
    });

  try {
    let response: Response;
    try {
      // A simple GET with no custom headers keeps this a CORS "simple request".
      response = await settings.fetchImpl(url, { signal: controller.signal, cache: "no-store" });
    } catch (error) {
      if (settings.outerSignal?.aborted) throw makeAbortError();
      if (timedOut) throw fail("timeout", "data.gov.my took too long to respond. The board will try again shortly.");
      throw fail(
        "network",
        "Couldn't reach data.gov.my from this browser. The source may be rate-limiting this connection, or the network is unavailable.",
      );
    }

    if (!response.ok) {
      let detail = "";
      try {
        detail = extractApiDetail(await response.text());
      } catch {
        // The status code is still enough to explain the failure.
      }
      if (settings.outerSignal?.aborted) throw makeAbortError();
      if (response.status === 429) {
        const retryAfter = parseRetryAfterSeconds(response.headers.get("retry-after"), detail, settings.now());
        const waitText = retryAfter ? ` It asked us to wait about ${retryAfter} seconds.` : "";
        throw fail("http", `data.gov.my is rate-limiting requests right now (HTTP 429).${waitText}`, {
          status: 429,
          ...(retryAfter ? { retry_after_seconds: retryAfter } : {}),
        });
      }
      const detailText = detail ? ` ${detail}` : "";
      throw fail("http", `data.gov.my answered with HTTP ${response.status}.${detailText}`.trim(), {
        status: response.status,
      });
    }

    let buffer: ArrayBuffer;
    try {
      buffer = await response.arrayBuffer();
    } catch {
      if (settings.outerSignal?.aborted) throw makeAbortError();
      if (timedOut) throw fail("timeout", "The response from data.gov.my was cut short. The board will try again shortly.");
      throw fail("network", "The connection to data.gov.my dropped before the feed finished loading.");
    }

    if (settings.outerSignal?.aborted) throw makeAbortError();
    if (timedOut) throw fail("timeout", "data.gov.my took too long to send the feed. The board will try again shortly.");
    if (buffer.byteLength === 0) {
      throw fail("decode", "data.gov.my returned an empty response instead of a GTFS-Realtime feed.");
    }

    const fetchedAt = Math.floor(settings.now() / 1000);
    try {
      return decodeVehiclePositions(new Uint8Array(buffer), {
        feedId: service.id,
        sourceUrl: url,
        fetchedAt,
        bbox: service.bbox,
        staleAfterSeconds: settings.staleAfterSeconds,
        futureSkewSeconds: settings.futureSkewSeconds,
      });
    } catch (error) {
      if (error instanceof FeedDecodeError) {
        throw fail("decode", "data.gov.my returned a response that wasn't valid GTFS-Realtime data.");
      }
      throw fail("decode", "The feed could not be decoded in this browser.");
    }
  } finally {
    clearTimeout(timeoutHandle);
    settings.outerSignal?.removeEventListener("abort", onOuterAbort);
  }
}

/**
 * Fetch every realtime endpoint for the selected service and return one merged
 * snapshot. Endpoints for a service are requested strictly one after another
 * (Seremban's A then B operators), never in parallel. A partial success keeps
 * the available operators' vehicles and reports the failed endpoint separately.
 */
export async function fetchServiceFeed(
  service: FeedTransportService,
  options: FetchServiceFeedOptions = {},
): Promise<FeedServiceResult> {
  const {
    fetchImpl = (input: string, init?: RequestInit) => globalThis.fetch(input, init),
    signal,
    now = Date.now,
    timeoutMs = REQUEST_TIMEOUT_MS,
    gapMs = SEQUENTIAL_ENDPOINT_GAP_MS,
    staleAfterSeconds = 120,
    futureSkewSeconds = 60,
  } = options;

  if (service.realtime_urls.length === 0) {
    throw new FeedFetchError([
      {
        url: "",
        endpoint_id: service.id,
        kind: "http",
        message: "This service does not publish a realtime vehicle feed.",
      },
    ]);
  }

  const snapshots: FeedSnapshot[] = [];
  const failures: EndpointFailure[] = [];

  for (let index = 0; index < service.realtime_urls.length; index += 1) {
    if (signal?.aborted) throw makeAbortError();
    const url = service.realtime_urls[index];
    try {
      const snapshot = await fetchEndpoint(service, url, {
        fetchImpl,
        outerSignal: signal,
        now,
        timeoutMs,
        staleAfterSeconds,
        futureSkewSeconds,
      });
      snapshots.push(snapshot);
    } catch (error) {
      if (isAbortError(error)) throw error;
      if (error instanceof EndpointError) {
        failures.push(error.failure);
      } else {
        failures.push({
          url,
          endpoint_id: endpointIdFromUrl(url),
          kind: "network",
          message: "Couldn't reach data.gov.my from this browser.",
        });
      }
    }

    if (index < service.realtime_urls.length - 1 && gapMs > 0) {
      await abortableDelay(gapMs, signal);
    }
  }

  if (snapshots.length === 0) {
    throw new FeedFetchError(failures);
  }

  return {
    snapshot: mergeSnapshots(snapshots),
    failures,
  };
}
