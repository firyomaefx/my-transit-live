import { describe, expect, it } from "vitest";

import {
  AsyncRateLimiter,
  AsyncTransitClient,
  ConfigurationError,
  FeedDecodeError,
  FeedFetchError,
  FeedNotFoundError,
  StaticFeedUnavailableError,
  TransitClient,
  canonicalJson,
  loadRegistry,
  type FetchLike,
  type RateLimiter,
  type Registry,
} from "../src/index.js";
import {
  CANONICAL_CONFIG,
  RAPID_URL,
  encodeFeed,
  rapidExpected,
  rapidPayload,
} from "./helpers.js";

function registry(): Registry {
  return loadRegistry(CANONICAL_CONFIG);
}

function okResponse(bytes: Uint8Array): Response {
  return new Response(Buffer.from(bytes), { status: 200 });
}

function recordingFetch(
  responder: (url: string, init?: RequestInit, call?: number) => Response | Promise<Response>,
): { fetchImpl: FetchLike; calls: Array<{ url: string; init?: RequestInit }> } {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  return {
    calls,
    fetchImpl: async (url, init) => {
      calls.push({ url, ...(init === undefined ? {} : { init }) });
      return await responder(url, init, calls.length);
    },
  };
}

describe("AsyncRateLimiter", () => {
  it("enforces the interval, defers backoff and works with an injected clock/sleep", async () => {
    let now = 100;
    const slept: number[] = [];
    const limiter = new AsyncRateLimiter(16, {
      clock: () => now,
      sleep: async (seconds) => {
        slept.push(seconds);
        now += seconds;
      },
    });
    await limiter.wait();
    expect(slept).toEqual([]);
    await limiter.wait();
    expect(slept).toEqual([16]);
    limiter.defer(30);
    await limiter.wait();
    expect(slept).toEqual([16, 30]);
    limiter.defer(-1);
    limiter.defer(0);
    await limiter.wait();
    expect(slept).toEqual([16, 30, 16]);
  });

  it("serializes concurrent callers", async () => {
    let now = 0;
    const slept: number[] = [];
    const limiter = new AsyncRateLimiter(16, {
      clock: () => now,
      sleep: async (seconds) => {
        slept.push(seconds);
        now += seconds;
      },
    });
    await Promise.all([limiter.wait(), limiter.wait(), limiter.wait()]);
    expect(slept).toEqual([16, 16]);
    expect(now).toBe(32);
  });

  it("rejects negative intervals and defaults to registry-sourced intervals", () => {
    expect(() => new AsyncRateLimiter(-1)).toThrow(RangeError);
    expect(() => new AsyncRateLimiter(Number.NaN)).toThrow(RangeError);
    const limiter = new AsyncRateLimiter(16);
    expect(limiter.minIntervalSeconds).toBe(16);
    expect(typeof limiter.wait).toBe("function");
    expect(typeof limiter.defer).toBe("function");
    expect(AsyncTransitClient).toBe(TransitClient);
  });
});

describe("TransitClient", () => {
  it("uses a shared serialized default limiter with the registry minimum interval", () => {
    const reg = registry();
    expect(reg.api.min_request_interval_seconds).toBe(16);
    const client = new TransitClient({ registry: reg });
    expect(client.registry).toBe(reg);
    expect(client.limiter).toBeInstanceOf(AsyncRateLimiter);
    expect((client.limiter as AsyncRateLimiter).minIntervalSeconds).toBe(16);
    expect(typeof client.fetchImpl).toBe("function");
    expect(typeof client.now).toBe("function");
    expect(client.now()).toBeGreaterThan(1_700_000_000);
  });

  it("fetches and decodes one logical feed through injected collaborators", async () => {
    const reg = registry();
    const payload = rapidPayload();
    const { fetchImpl, calls } = recordingFetch(() => okResponse(payload));
    let clockReads = 0;
    const client = new TransitClient({
      registry: reg,
      fetchImpl,
      now: () => {
        clockReads += 1;
        return 1_700_000_101.9;
      },
      limiter: new AsyncRateLimiter(0),
    });
    const snapshot = await client.getVehiclePositions("rapid-bus-kl");
    expect(canonicalJson(snapshot)).toBe(rapidExpected());
    expect(snapshot.fetched_at).toBe(1_700_000_101);
    expect(clockReads).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(RAPID_URL);
    expect(calls[0]?.init?.method).toBe("GET");
    expect(calls[0]?.init?.redirect).toBe("follow");
    expect(calls[0]?.init?.headers).toMatchObject({
      Accept: "*/*",
      "User-Agent": "my-transit-live/0.1.0",
    });
  });

  it("accepts per-call fetchImpl, now and limiter overrides", async () => {
    const reg = registry();
    const payload = rapidPayload();
    let waited = 0;
    const limiter: RateLimiter = {
      async wait() {
        waited += 1;
      },
      defer() {
        throw new Error("not expected");
      },
    };
    const { fetchImpl, calls } = recordingFetch(() => okResponse(payload));
    const client = new TransitClient({ registry: reg });
    const snapshot = await client.getVehiclePositions("rapid-bus-kl", {
      fetchImpl,
      now: () => 1_700_000_101,
      limiter,
      reconcile: false,
    });
    expect(canonicalJson(snapshot)).toBe(rapidExpected());
    expect(calls).toHaveLength(1);
    expect(waited).toBe(1);
    // The default client limiter was never used by the overridden call.
    await expect(client.getVehiclePositions("nope")).rejects.toBeInstanceOf(FeedNotFoundError);
  });

  it("sequentially fetches Seremban A/B and merges without losing endpoint IDs", async () => {
    const reg = registry();
    const payload = rapidPayload();
    let limiterClock = 1000;
    const slept: number[] = [];
    const limiter = new AsyncRateLimiter(16, {
      clock: () => limiterClock,
      sleep: async (seconds) => {
        slept.push(seconds);
        limiterClock += seconds;
      },
    });
    const requestClock: number[] = [];
    const { fetchImpl, calls } = recordingFetch(() => {
      requestClock.push(limiterClock);
      return okResponse(payload);
    });
    const client = new TransitClient({
      registry: reg,
      limiter,
      fetchImpl,
      now: () => 1_700_000_101,
    });
    const merged = await client.getVehiclePositions("mybas-seremban");
    expect(calls.map((call) => call.url)).toEqual([
      "https://api.data.gov.my/gtfs-realtime/vehicle-position/mybas-seremban-a",
      "https://api.data.gov.my/gtfs-realtime/vehicle-position/mybas-seremban-b",
    ]);
    expect(slept).toEqual([16]);
    expect(requestClock).toEqual([1000, 1016]);
    expect(merged.feed_id).toBe("mybas-seremban");
    expect(merged.fetched_at).toBe(1_700_000_101);
    expect(merged.vehicles).toHaveLength(12);
    expect(new Set(merged.vehicles.map((vehicle) => vehicle.endpoint_id))).toEqual(
      new Set(["mybas-seremban-a", "mybas-seremban-b"]),
    );
    expect(merged.issues).toHaveLength(6);
    expect(merged.stats).toEqual({
      decoded_vehicles: 16,
      emitted_vehicles: 12,
      // The fixture contains clear outside-envelope drift; the widened provisional
      // Negeri Sembilan envelope also covers the remaining in-envelope test coordinates.
      invalid_geo: 2,
      stale: 4,
      eligible: 4,
      issue_count: 6,
    });
  });

  it("shares one limiter across separate logical feed calls", async () => {
    const reg = registry();
    const ktmbPayload = encodeFeed([
      {
        id: "rail-1",
        vehicle: {
          id: "EMU-12",
          tripId: "KTMB-100",
          routeId: "SEREMBAN-LINE",
          position: { latitude: 3.0, longitude: 101.7 },
          timestamp: 1_700_000_000,
        },
      },
    ]);
    let clock = 0;
    const slept: number[] = [];
    const limiter = new AsyncRateLimiter(16, {
      clock: () => clock,
      sleep: async (seconds) => {
        slept.push(seconds);
        clock += seconds;
      },
    });
    const requestClock: number[] = [];
    const { fetchImpl, calls } = recordingFetch((url) => {
      requestClock.push(clock);
      return okResponse(url.includes("/ktmb") ? ktmbPayload : rapidPayload());
    });
    const client = new TransitClient({
      registry: reg,
      limiter,
      fetchImpl,
      now: () => 1_700_000_101,
    });
    const first = await client.getVehiclePositions("ktmb");
    const second = await client.getVehiclePositions("rapid-bus-kl");
    expect(calls).toHaveLength(2);
    expect(slept).toEqual([16]);
    expect(requestClock).toEqual([0, 16]);
    expect(first.stats.eligible).toBe(1);
    expect(second.stats.eligible).toBe(2);
    expect(first.vehicles[0]?.vehicle_id).toBe("EMU-12");
  });

  it("retries 429 and succeeds via the shared limiter without real sleeps", async () => {
    const reg = registry();
    const payload = rapidPayload();
    const defers: number[] = [];
    let waits = 0;
    const limiter: RateLimiter = {
      async wait() {
        waits += 1;
      },
      defer(seconds) {
        defers.push(seconds);
      },
    };
    const { fetchImpl, calls } = recordingFetch((_url, _init, call) => {
      if (call === 1) return new Response("rate limited", { status: 429 });
      return okResponse(payload);
    });
    const client = new TransitClient({ registry: reg });
    const snapshot = await client.getVehiclePositions("rapid-bus-kl", {
      fetchImpl,
      now: () => 1_700_000_101,
      limiter,
    });
    expect(canonicalJson(snapshot)).toBe(rapidExpected());
    expect(calls).toHaveLength(2);
    expect(waits).toBe(2);
    // Missing Retry-After defaults to 30 seconds.
    expect(defers).toEqual([30]);
  });

  it("honours Retry-After through an injected limiter clock/sleep", async () => {
    const reg = registry();
    const payload = rapidPayload();
    let clock = 1000;
    const slept: number[] = [];
    const limiter = new AsyncRateLimiter(16, {
      clock: () => clock,
      sleep: async (seconds) => {
        slept.push(seconds);
        clock += seconds;
      },
    });
    let attempts = 0;
    const { fetchImpl } = recordingFetch(() => {
      attempts += 1;
      if (attempts === 1) {
        return new Response("slow down", { status: 429, headers: { "Retry-After": "30" } });
      }
      return okResponse(payload);
    });
    const client = new TransitClient({
      registry: reg,
      limiter,
      fetchImpl,
      now: () => 1_700_000_101,
    });
    const snapshot = await client.getVehiclePositions("rapid-bus-kl");
    expect(attempts).toBe(2);
    expect(slept).toEqual([30]);
    expect(clock).toBe(1030);
    expect(canonicalJson(snapshot)).toBe(rapidExpected());
  });

  it("handles zero, invalid and HTTP-date Retry-After values", async () => {
    const reg = registry();
    const payload = rapidPayload();

    for (const [header, expectedDefer] of [
      ["0", 0],
      ["-5", 0],
      ["not-a-number", 30],
      ["Wed, 21 Oct 2015 07:28:00 GMT", 30],
      ["", 30],
    ] as const) {
      const defers: number[] = [];
      const limiter: RateLimiter = {
        async wait() {},
        defer(seconds) {
          defers.push(seconds);
        },
      };
      let attempts = 0;
      const { fetchImpl, calls } = recordingFetch(() => {
        attempts += 1;
        if (attempts === 1) {
          return new Response("slow", {
            status: 429,
            headers: header === "" ? {} : { "Retry-After": header },
          });
        }
        return okResponse(payload);
      });
      const client = new TransitClient({ registry: reg });
      const snapshot = await client.getVehiclePositions("rapid-bus-kl", {
        fetchImpl,
        now: () => 1_700_000_101,
        limiter,
      });
      expect(calls).toHaveLength(2);
      expect(defers).toEqual([expectedDefer]);
      expect(snapshot.stats.eligible).toBe(2);
    }
  });

  it("gives up after three 429 attempts with a typed FeedFetchError", async () => {
    const reg = registry();
    const defers: number[] = [];
    let waits = 0;
    const limiter: RateLimiter = {
      async wait() {
        waits += 1;
      },
      defer(seconds) {
        defers.push(seconds);
      },
    };
    const { fetchImpl, calls } = recordingFetch(
      () => new Response("still limited", { status: 429, headers: { "Retry-After": "0" } }),
    );
    const client = new TransitClient({ registry: reg });
    let caught: unknown;
    try {
      await client.getVehiclePositions("rapid-bus-kl", {
        fetchImpl,
        now: () => 1_700_000_101,
        limiter,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(FeedFetchError);
    const error = caught as FeedFetchError;
    expect(error.url).toBe(RAPID_URL);
    expect(error.status_code).toBe(429);
    expect(error.statusCode).toBe(429);
    expect(error.message).toBe("Upstream returned HTTP 429");
    expect(calls).toHaveLength(3);
    expect(waits).toBe(3);
    expect(defers).toEqual([0, 0]);
  });

  it("wraps non-429 HTTP failures and network failures in typed FeedFetchError", async () => {
    const reg = registry();
    const limiter = new AsyncRateLimiter(0);
    const client = new TransitClient({ registry: reg, limiter, now: () => 1_700_000_101 });

    const unavailable = recordingFetch(() => new Response("down", { status: 503 }));
    let caught: unknown;
    try {
      await client.getVehiclePositions("rapid-bus-kl", { fetchImpl: unavailable.fetchImpl });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(FeedFetchError);
    const httpError = caught as FeedFetchError;
    expect(httpError.url).toBe(RAPID_URL);
    expect(httpError.status_code).toBe(503);
    expect(httpError.statusCode).toBe(503);
    expect(httpError.message).toBe("Upstream returned HTTP 503");
    expect(unavailable.calls).toHaveLength(1);

    const offline = recordingFetch(() => {
      throw new Error("offline");
    });
    let networkCaught: unknown;
    try {
      await client.getVehiclePositions("ktmb", { fetchImpl: offline.fetchImpl });
    } catch (error) {
      networkCaught = error;
    }
    expect(networkCaught).toBeInstanceOf(FeedFetchError);
    const networkError = networkCaught as FeedFetchError;
    expect(networkError.url).toBe("https://api.data.gov.my/gtfs-realtime/vehicle-position/ktmb");
    expect(networkError.status_code).toBeNull();
    expect(networkError.statusCode).toBeNull();
    expect(networkError.message).toBe("Request failed: offline");
    expect((networkError.cause as Error).message).toBe("offline");
    expect(offline.calls).toHaveLength(1);

    // A non-429 client error (400) is not retried.
    const badRequest = recordingFetch(() => new Response("bad", { status: 400 }));
    await expect(
      client.getVehiclePositions("ktmb", { fetchImpl: badRequest.fetchImpl }),
    ).rejects.toMatchObject({ status_code: 400 });
    expect(badRequest.calls).toHaveLength(1);
  });

  it("rejects static-only feeds, unknown feeds and reconcile before any network request", async () => {
    const reg = registry();
    let waits = 0;
    const limiter: RateLimiter = {
      async wait() {
        waits += 1;
      },
      defer() {
        throw new Error("not expected");
      },
    };
    const { fetchImpl, calls } = recordingFetch(() => {
      throw new Error("fetch must not be called");
    });
    const client = new TransitClient({ registry: reg });
    await expect(
      client.getVehiclePositions("rapid-rail-kl", {
        fetchImpl,
        now: () => 1_700_000_101,
        limiter,
      }),
    ).rejects.toBeInstanceOf(StaticFeedUnavailableError);
    await expect(
      client.getVehiclePositions("rapid-rail-kl", { fetchImpl, limiter }),
    ).rejects.toThrow("rapid-rail-kl currently has no supported realtime feed");

    await expect(
      client.getVehiclePositions("nope", { fetchImpl, now: () => 1, limiter }),
    ).rejects.toBeInstanceOf(FeedNotFoundError);

    await expect(
      client.getVehiclePositions("rapid-bus-kl", {
        fetchImpl,
        now: () => 1_700_000_101,
        limiter,
        reconcile: true,
      }),
    ).rejects.toBeInstanceOf(ConfigurationError);
    expect(calls).toHaveLength(0);
    expect(waits).toBe(0);
  });

  it("propagates FeedDecodeError for malformed 200 payloads", async () => {
    const reg = registry();
    const { fetchImpl } = recordingFetch(
      () => new Response(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff]), { status: 200 }),
    );
    const client = new TransitClient({ registry: reg });
    let caught: unknown;
    try {
      await client.getVehiclePositions("rapid-bus-kl", {
        fetchImpl,
        now: () => 1_700_000_101,
        limiter: new AsyncRateLimiter(0),
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(FeedDecodeError);
    expect((caught as FeedDecodeError).feed_id).toBe("rapid-bus-kl");
  });

  it("does not return partial Seremban data when the second request fails", async () => {
    const reg = registry();
    const payload = rapidPayload();
    const { fetchImpl, calls } = recordingFetch((_url, _init, call) =>
      call === 1 ? okResponse(payload) : new Response("upstream down", { status: 502 }),
    );
    const client = new TransitClient({ registry: reg });
    await expect(
      client.getVehiclePositions("mybas-seremban", {
        fetchImpl,
        now: () => 1_700_000_101,
        limiter: new AsyncRateLimiter(0),
      }),
    ).rejects.toMatchObject({
      name: "FeedFetchError",
      status_code: 502,
      url: "https://api.data.gov.my/gtfs-realtime/vehicle-position/mybas-seremban-b",
    });
    expect(calls).toHaveLength(2);
  });
});
