/** Async Node 22 client for the documented data.gov.my GTFS feeds. */

import {
  ConfigurationError,
  FeedFetchError,
  StaticFeedUnavailableError,
} from "./errors.js";
import type { FeedSnapshot } from "./models.js";
import { decodeVehiclePositions, mergeSnapshots } from "./normalize.js";
import {
  AsyncRateLimiter,
  type RateLimiter,
} from "./rate_limit.js";
import { loadRegistry, type Registry, type Service } from "./registry.js";

/** Minimal fetch shape compatible with the built-in global fetch. */
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface TransitClientOptions {
  /** Defaults to the canonical registry (config/feeds.json). */
  registry?: Registry;
  /** Shared limiter; defaults to one AsyncRateLimiter(registry.api.min_request_interval_seconds). */
  limiter?: RateLimiter;
  /** Defaults to the Node 22 built-in fetch. */
  fetchImpl?: FetchLike;
  /** Epoch-seconds clock used for fetched_at (defaults to Date.now()/1000). */
  now?: () => number;
}

export interface GetVehiclePositionsOptions {
  /** Reserved for static-schedule reconciliation. Currently must be false/omitted. */
  reconcile?: boolean;
  /** Override the client fetch for this call (tests, proxies, instrumentation). */
  fetchImpl?: FetchLike;
  /** Override the epoch-seconds clock for this call. */
  now?: () => number;
  /** Override the shared limiter for this call. */
  limiter?: RateLimiter;
}

const MAX_ATTEMPTS = 3;

function retryAfterSeconds(response: Response): number {
  const value = response.headers.get("retry-after");
  if (value === null || value.trim() === "") return 30;
  const parsed = Number(value.trim());
  if (!Number.isFinite(parsed)) return 30;
  return Math.max(0, parsed);
}

function requestErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Async client for the documented data.gov.my GTFS feeds.
 *
 * One instance owns a single serialized rate limiter shared by every call, so
 * requests start at least `registry.api.min_request_interval_seconds` (16s for
 * the canonical registry) apart. Seremban A/B URLs are fetched sequentially and
 * merged without losing endpoint IDs. HTTP 429 responses are retried up to
 * three attempts in total, honouring Retry-After through the limiter.
 */
export class TransitClient {
  readonly registry: Registry;
  readonly limiter: RateLimiter;
  readonly fetchImpl: FetchLike;
  readonly now: () => number;

  constructor(options: TransitClientOptions = {}) {
    this.registry = options.registry ?? loadRegistry();
    this.limiter =
      options.limiter ??
      new AsyncRateLimiter(this.registry.api.min_request_interval_seconds);
    this.fetchImpl =
      options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
    this.now = options.now ?? (() => Date.now() / 1000);
  }

  private async get(url: string, fetchImpl: FetchLike, limiter: RateLimiter): Promise<Uint8Array> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      await limiter.wait();
      let response: Response;
      try {
        response = await fetchImpl(url, {
          method: "GET",
          redirect: "follow",
          headers: {
            Accept: "*/*",
            "User-Agent": "my-transit-live/0.1.0",
          },
        });
      } catch (error) {
        throw new FeedFetchError(url, `Request failed: ${requestErrorMessage(error)}`, null, {
          cause: error,
        });
      }
      if (response.status === 429 && attempt < MAX_ATTEMPTS - 1) {
        const delay = retryAfterSeconds(response);
        limiter.defer(delay);
        try {
          await response.body?.cancel();
        } catch {
          // The retry budget and defer above are authoritative; a body-cancel
          // failure must not mask the 429 handling.
        }
        continue;
      }
      if (response.status < 200 || response.status >= 300) {
        try {
          await response.body?.cancel();
        } catch {
          // Preserve the typed HTTP error below.
        }
        throw new FeedFetchError(
          url,
          `Upstream returned HTTP ${response.status}`,
          response.status,
        );
      }
      try {
        return new Uint8Array(await response.arrayBuffer());
      } catch (error) {
        throw new FeedFetchError(url, `Request failed: ${requestErrorMessage(error)}`, null, {
          cause: error,
        });
      }
    }
    // The loop always returns or throws on the last attempt.
    throw new FeedFetchError(url, "Upstream rate limit persisted after retries", 429);
  }

  /**
   * Fetch and normalize one logical feed. Services with two realtime endpoints
   * (mybas-seremban) are fetched sequentially through the same limiter and
   * merged. Static-only services raise StaticFeedUnavailableError.
   */
  async getVehiclePositions(
    feedId: string,
    options: GetVehiclePositionsOptions = {},
  ): Promise<FeedSnapshot> {
    const service: Service = this.registry.get(feedId);
    if (service.static_only || service.realtime_urls.length === 0) {
      throw new StaticFeedUnavailableError(
        `${feedId} currently has no supported realtime feed`,
      );
    }
    if (options.reconcile === true) {
      throw new ConfigurationError(
        "Static schedule reconciliation is not implemented in this minimal TypeScript client; " +
          "omit reconcile or pass reconcile: false.",
      );
    }
    const fetchImpl = options.fetchImpl ?? this.fetchImpl;
    const now = options.now ?? this.now;
    const limiter = options.limiter ?? this.limiter;

    const snapshots: FeedSnapshot[] = [];
    for (const url of service.realtime_urls) {
      const payload = await this.get(url, fetchImpl, limiter);
      const fetchedAt = Math.trunc(now());
      snapshots.push(
        decodeVehiclePositions(payload, {
          feed_id: feedId,
          source_url: url,
          fetched_at: fetchedAt,
          bbox: service.bbox,
          stale_after_seconds: this.registry.api.stale_after_seconds,
          future_skew_seconds: this.registry.api.future_skew_seconds,
        }),
      );
    }
    return mergeSnapshots(snapshots);
  }
}

/** Alias mirroring the Python AsyncTransitClient name. */
export const AsyncTransitClient = TransitClient;
export type AsyncTransitClient = TransitClient;
