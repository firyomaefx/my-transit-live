import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { describeFeedFailures } from "../hooks/useServiceFeed";
import {
  FeedFetchError,
  fetchServiceFeed,
  isAbortError,
  type FeedTransportService,
  type FetchLike,
} from "../lib/transport";

const fixtureBytes = new Uint8Array(
  readFileSync(new URL("./fixtures/rapid-bus-kl.vehicle.pb", import.meta.url)),
);

const NOW_MS = 1700000101000;
const now = (): number => NOW_MS;
const protobufResponse = (): Response =>
  new Response(fixtureBytes, { status: 200, headers: { "content-type": "application/x-protobuf" } });

// The transport tests reuse the rapid-bus-kl fixture, so these synthetic
// service records use the matching Klang Valley bbox to exercise merge counts.
const ktmb: FeedTransportService = {
  id: "ktmb",
  realtime_urls: ["https://api.data.gov.my/gtfs-realtime/vehicle-position/ktmb"],
  bbox: [101.2, 2.7, 102.0, 3.4],
};

const seremban: FeedTransportService = {
  id: "mybas-seremban",
  realtime_urls: [
    "https://api.data.gov.my/gtfs-realtime/vehicle-position/mybas-seremban-a",
    "https://api.data.gov.my/gtfs-realtime/vehicle-position/mybas-seremban-b",
  ],
  bbox: [101.2, 2.7, 102.0, 3.4],
};

const rapidRailStatic: FeedTransportService = {
  id: "rapid-rail-kl",
  realtime_urls: [],
  bbox: [101.2, 2.7, 102.0, 3.4],
};

describe("fetchServiceFeed", () => {
  it("requests only the selected service's realtime URL and decodes the response", async () => {
    const calls: string[] = [];
    const fetchImpl: FetchLike = async (input) => {
      calls.push(input);
      return protobufResponse();
    };
    const result = await fetchServiceFeed(ktmb, { fetchImpl, now, gapMs: 0 });
    expect(calls).toEqual([ktmb.realtime_urls[0]]);
    expect(result.failures).toEqual([]);
    expect(result.snapshot.feed_id).toBe("ktmb");
    expect(result.snapshot.vehicles).toHaveLength(6);
    expect(result.snapshot.vehicles[0].endpoint_id).toBe("ktmb");
    expect(result.snapshot.stats.eligible).toBe(2);
  });

  it("fetches Seremban's two endpoints strictly sequentially, never in parallel", async () => {
    const events: string[] = [];
    let active = 0;
    let peakConcurrency = 0;
    const fetchImpl: FetchLike = async (input) => {
      const label = input.endsWith("-a") ? "a" : "b";
      active += 1;
      peakConcurrency = Math.max(peakConcurrency, active);
      events.push(`start-${label}`);
      await new Promise((resolve) => setTimeout(resolve, label === "a" ? 18 : 4));
      events.push(`end-${label}`);
      active -= 1;
      return protobufResponse();
    };

    const result = await fetchServiceFeed(seremban, { fetchImpl, now, gapMs: 0 });

    expect(events).toEqual(["start-a", "end-a", "start-b", "end-b"]);
    expect(peakConcurrency).toBe(1);
    expect(result.failures).toEqual([]);
    expect(result.snapshot.feed_id).toBe("mybas-seremban");
    expect(result.snapshot.vehicles).toHaveLength(12);
    expect(new Set(result.snapshot.vehicles.map((vehicle) => vehicle.endpoint_id))).toEqual(
      new Set(["mybas-seremban-a", "mybas-seremban-b"]),
    );
    expect(result.snapshot.stats.eligible).toBe(4);
    expect(result.snapshot.stats.issue_count).toBe(6);
  });

  it("keeps a partial multi-operator result and reports the failed endpoint", async () => {
    let call = 0;
    const fetchImpl: FetchLike = async () => {
      call += 1;
      if (call === 1) {
        return new Response(JSON.stringify({ detail: "upstream temporarily unavailable" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        });
      }
      return protobufResponse();
    };
    const result = await fetchServiceFeed(seremban, { fetchImpl, now, gapMs: 0 });
    expect(call).toBe(2);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toMatchObject({
      endpoint_id: "mybas-seremban-a",
      kind: "http",
      status: 503,
    });
    expect(result.failures[0].message).toContain("HTTP 503");
    expect(result.snapshot.vehicles.every((vehicle) => vehicle.endpoint_id === "mybas-seremban-b")).toBe(true);
    expect(result.snapshot.vehicles).toHaveLength(6);
  });

  it("throws FeedFetchError when every endpoint fails", async () => {
    const fetchImpl: FetchLike = async () =>
      new Response(JSON.stringify({ detail: "upstream error" }), {
        status: 502,
        headers: { "content-type": "application/json" },
      });
    await expect(fetchServiceFeed(seremban, { fetchImpl, now, gapMs: 0 })).rejects.toMatchObject({
      name: "FeedFetchError",
      failures: [
        { endpoint_id: "mybas-seremban-a", kind: "http", status: 502 },
        { endpoint_id: "mybas-seremban-b", kind: "http", status: 502 },
      ],
    });
  });

  it("explains HTTP 429 rate limiting and reads Retry-After / detail seconds", async () => {
    let calls = 0;
    const fetchImpl: FetchLike = async () => {
      calls += 1;
      return new Response(
        JSON.stringify({ detail: "Request was throttled. Expected available in 34 seconds." }),
        { status: 429, headers: { "content-type": "application/json" } },
      );
    };
    const error = await fetchServiceFeed(ktmb, { fetchImpl, now, gapMs: 0 }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(FeedFetchError);
    const failures = (error as FeedFetchError).failures;
    expect(calls).toBe(1);
    expect(failures[0]).toMatchObject({
      kind: "http",
      status: 429,
      retry_after_seconds: 34,
    });
    expect(failures[0].message).toContain("rate-limiting");
    expect(failures[0].message).toContain("34 seconds");
  });

  it("does not retry a throttled selected service against other services", async () => {
    const called: string[] = [];
    const fetchImpl: FetchLike = async (input) => {
      called.push(input);
      return new Response("[]", { status: 429, headers: { "content-type": "application/json" } });
    };
    await expect(fetchServiceFeed(ktmb, { fetchImpl, now, gapMs: 0 })).rejects.toBeInstanceOf(FeedFetchError);
    expect(called).toEqual(ktmb.realtime_urls);
  });

  it("reports decode failures for a 200 response that is not GTFS-Realtime protobuf", async () => {
    const fetchImpl: FetchLike = async () =>
      new Response(new TextEncoder().encode("<html>maintenance</html>"), { status: 200 });
    const error = await fetchServiceFeed(ktmb, { fetchImpl, now, gapMs: 0 }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(FeedFetchError);
    const failure = (error as FeedFetchError).failures[0];
    expect(failure.kind).toBe("decode");
    expect(failure.message).toContain("wasn't valid GTFS-Realtime");
  });

  it("reports empty 200 responses as decode failures", async () => {
    const fetchImpl: FetchLike = async () => new Response(new Uint8Array(), { status: 200 });
    const error = await fetchServiceFeed(ktmb, { fetchImpl, now, gapMs: 0 }).catch((caught: unknown) => caught);
    expect((error as FeedFetchError).failures[0]).toMatchObject({
      kind: "decode",
      message: expect.stringContaining("empty response"),
    });
  });

  it("reports network failures honestly without inventing data", async () => {
    const fetchImpl: FetchLike = async () => {
      throw new TypeError("Failed to fetch");
    };
    const error = await fetchServiceFeed(ktmb, { fetchImpl, now, gapMs: 0 }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(FeedFetchError);
    expect((error as FeedFetchError).failures[0].kind).toBe("network");
    expect((error as FeedFetchError).failures[0].message).toContain("Couldn't reach data.gov.my");
  });

  it("times out a hanging request and reports a timeout failure", async () => {
    const fetchImpl: FetchLike = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    const error = await fetchServiceFeed(ktmb, { fetchImpl, now, gapMs: 0, timeoutMs: 25 }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(FeedFetchError);
    expect((error as FeedFetchError).failures[0].kind).toBe("timeout");
  });

  it("propagates outer cancellation as an AbortError rather than a feed failure", async () => {
    const controller = new AbortController();
    const fetchImpl: FetchLike = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    const pending = fetchServiceFeed(ktmb, {
      fetchImpl,
      now,
      gapMs: 0,
      signal: controller.signal,
      timeoutMs: 5000,
    });
    controller.abort();
    const error = await pending.catch((caught: unknown) => caught);
    expect(isAbortError(error)).toBe(true);
  });

  it("refuses to fetch a static-only service with no realtime URLs", async () => {
    let called = false;
    const fetchImpl: FetchLike = async () => {
      called = true;
      return protobufResponse();
    };
    await expect(fetchServiceFeed(rapidRailStatic, { fetchImpl, now })).rejects.toBeInstanceOf(FeedFetchError);
    expect(called).toBe(false);
  });
});

describe("describeFeedFailures", () => {
  it("returns a human explanation for empty failure lists", () => {
    const info = describeFeedFailures([]);
    expect(info.title).toBeTruthy();
    expect(info.message).toContain("No response");
    expect(info.retryAfterSeconds).toBeNull();
  });

  it("uses the slowest Retry-After across operators", () => {
    const info = describeFeedFailures([
      {
        url: "a",
        endpoint_id: "mybas-seremban-a",
        kind: "http",
        status: 429,
        message: "slow down",
        retry_after_seconds: 12,
      },
      {
        url: "b",
        endpoint_id: "mybas-seremban-b",
        kind: "http",
        status: 429,
        message: "slow down",
        retry_after_seconds: 30,
      },
    ]);
    expect(info.title).toContain("rate-limiting");
    expect(info.retryAfterSeconds).toBe(30);
    expect(info.message).toContain("mybas-seremban-a: slow down");
    expect(info.message).toContain("mybas-seremban-b: slow down");
  });
});
