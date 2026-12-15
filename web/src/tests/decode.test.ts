import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  createEmptySnapshot,
  decodeVehiclePositions,
  endpointIdFromUrl,
  FeedDecodeError,
  mergeSnapshots,
} from "../lib/decode";
import { refreshSnapshotFreshness } from "../lib/enrichment";
import type { FeedSnapshot, VehicleObservation } from "../lib/types";

const fixtureBytes = new Uint8Array(
  readFileSync(new URL("./fixtures/rapid-bus-kl.vehicle.pb", import.meta.url)),
);
const expected = JSON.parse(
  readFileSync(new URL("./fixtures/rapid-bus-kl.expected.json", import.meta.url), "utf8"),
) as Record<string, unknown>;

const SOURCE_URL = "https://api.data.gov.my/gtfs-realtime/vehicle-position/prasarana?category=rapid-bus-kl";
const BBOX = [101.2, 2.7, 102.0, 3.4] as const;

function decodeFixture(fetchedAt = 1700000101): FeedSnapshot {
  return decodeVehiclePositions(fixtureBytes, {
    feedId: "rapid-bus-kl",
    sourceUrl: SOURCE_URL,
    fetchedAt,
    bbox: BBOX,
  });
}

function stripUid(vehicle: VehicleObservation): Omit<VehicleObservation, "uid"> {
  const { uid: _uid, ...canonical } = vehicle;
  return canonical;
}

describe("decodeVehiclePositions", () => {
  it("matches the canonical pipeline snapshot for the rapid-bus-kl fixture", () => {
    const snapshot = decodeFixture();
    const comparable = {
      ...snapshot,
      vehicles: snapshot.vehicles.map(stripUid),
    };
    expect(comparable).toEqual(expected);
  });

  it("produces unique internal uids and preserves endpoint ids", () => {
    const snapshot = decodeFixture();
    const uids = snapshot.vehicles.map((vehicle) => vehicle.uid);
    expect(new Set(uids).size).toBe(uids.length);
    expect(snapshot.vehicles.every((vehicle) => vehicle.endpoint_id === "rapid-bus-kl")).toBe(true);
  });

  it("flags stale, missing timestamp, future, and out-of-bounds observations as ineligible", () => {
    const snapshot = decodeFixture();
    const byId = new Map(snapshot.vehicles.map((vehicle) => [vehicle.vehicle_id ?? "missing", vehicle]));

    expect(byId.get("bus-1")).toMatchObject({ is_eligible: true, is_stale: false, geo_status: "valid" });
    expect(byId.get("bus-old")).toMatchObject({ is_eligible: false, is_stale: true });
    expect(byId.get("bus-old")?.quality_flags).toEqual(["stale_timestamp"]);
    expect(byId.get("bus-drift")).toMatchObject({
      is_eligible: false,
      is_valid_geo: false,
      geo_status: "out_of_bounds",
    });
    expect(byId.get("bus-nots")).toMatchObject({ vehicle_timestamp: null, is_stale: true });
    expect(byId.get("bus-nots")?.quality_flags).toEqual(["missing_timestamp", "stale_timestamp"]);
    expect(byId.get("bus-future")).toMatchObject({ is_eligible: false, is_stale: false });
    expect(byId.get("bus-future")?.quality_flags).toEqual(["future_timestamp"]);
    expect(byId.get("missing")).toMatchObject({
      vehicle_id: null,
      is_eligible: true,
      quality_flags: ["missing_vehicle_id"],
    });
  });

  it("threshold boundaries follow the documented strict comparisons", () => {
    const fetchedAt = 1700000101;
    // bus-1 timestamp is 1700000000. Age exactly 120 is NOT stale; 121 is stale.
    const atBoundary = decodeVehiclePositions(fixtureBytes, {
      feedId: "rapid-bus-kl",
      sourceUrl: SOURCE_URL,
      fetchedAt: 1700000000 + 120,
      bbox: BBOX,
    });
    expect(atBoundary.vehicles.find((vehicle) => vehicle.vehicle_id === "bus-1")?.is_stale).toBe(false);

    const justPast = decodeVehiclePositions(fixtureBytes, {
      feedId: "rapid-bus-kl",
      sourceUrl: SOURCE_URL,
      fetchedAt: 1700000000 + 121,
      bbox: BBOX,
    });
    expect(justPast.vehicles.find((vehicle) => vehicle.vehicle_id === "bus-1")?.is_stale).toBe(true);
    expect(justPast.vehicles.find((vehicle) => vehicle.vehicle_id === "bus-future")?.quality_flags).toContain(
      "future_timestamp",
    );

    // bus-future is stamped 1700000250. Checked 60s earlier, the report is
    // exactly 60s ahead, which is within tolerance; 61s ahead gets flagged.
    const atFutureBoundary = decodeVehiclePositions(fixtureBytes, {
      feedId: "rapid-bus-kl",
      sourceUrl: SOURCE_URL,
      fetchedAt: 1700000250 - 60,
      bbox: BBOX,
    });
    expect(atFutureBoundary.vehicles.find((vehicle) => vehicle.vehicle_id === "bus-future")?.quality_flags).not.toContain(
      "future_timestamp",
    );
    const pastFutureBoundary = decodeVehiclePositions(fixtureBytes, {
      feedId: "rapid-bus-kl",
      sourceUrl: SOURCE_URL,
      fetchedAt: 1700000250 - 61,
      bbox: BBOX,
    });
    expect(
      pastFutureBoundary.vehicles.find((vehicle) => vehicle.vehicle_id === "bus-future")?.quality_flags,
    ).toContain("future_timestamp");
    expect(fetchedAt).toBe(1700000101);
  });

  it("treats a missing service bbox as unknown geography, not valid", () => {
    const snapshot = decodeVehiclePositions(fixtureBytes, {
      feedId: "rapid-bus-kl",
      sourceUrl: SOURCE_URL,
      fetchedAt: 1700000101,
      bbox: null,
    });
    expect(snapshot.vehicles.every((vehicle) => vehicle.geo_status === "unknown")).toBe(true);
    expect(snapshot.vehicles.every((vehicle) => !vehicle.is_valid_geo && !vehicle.is_eligible)).toBe(true);
    expect(snapshot.stats.eligible).toBe(0);
    expect(snapshot.stats.invalid_geo).toBe(6);
    expect(snapshot.vehicles.every((vehicle) => !vehicle.quality_flags.includes("outside_service_bbox"))).toBe(true);
    expect(snapshot.vehicles.every((vehicle) => vehicle.quality_flags.includes("unknown_service_bbox"))).toBe(true);
  });

  it("throws a typed decode error for non-protobuf and empty payloads", () => {
    expect(() =>
      decodeVehiclePositions(new TextEncoder().encode("<html>rate limited</html>"), {
        feedId: "rapid-bus-kl",
        sourceUrl: SOURCE_URL,
        fetchedAt: 1700000101,
        bbox: BBOX,
      }),
    ).toThrow(FeedDecodeError);

    expect(() =>
      decodeVehiclePositions(new Uint8Array(), {
        feedId: "rapid-bus-kl",
        sourceUrl: SOURCE_URL,
        fetchedAt: 1700000101,
        bbox: BBOX,
      }),
    ).toThrow(FeedDecodeError);
  });
});

describe("mergeSnapshots", () => {
  it("returns a single snapshot unchanged", () => {
    const snapshot = decodeFixture();
    expect(mergeSnapshots([snapshot])).toBe(snapshot);
  });

  it("merges operators, sums counts, takes the latest feed timestamp, and keeps endpoint ids", () => {
    const first = decodeFixture();
    const second: FeedSnapshot = {
      ...decodeFixture(),
      feed_timestamp: first.feed_timestamp === null ? 1 : first.feed_timestamp + 5,
      vehicles: first.vehicles.map((vehicle) => ({
        ...vehicle,
        uid: vehicle.uid.replace(":rapid-bus-kl:", ":mybas-seremban-b:"),
        endpoint_id: "mybas-seremban-b",
        source_url: "https://api.data.gov.my/gtfs-realtime/vehicle-position/mybas-seremban-b",
      })),
      issues: first.issues.map((issue) => ({ ...issue, endpoint_id: "mybas-seremban-b" })),
    };
    const merged = mergeSnapshots([first, second]);
    expect(merged.vehicles).toHaveLength(12);
    expect(new Set(merged.vehicles.map((vehicle) => vehicle.endpoint_id))).toEqual(
      new Set(["rapid-bus-kl", "mybas-seremban-b"]),
    );
    expect(merged.feed_timestamp).toBe((first.feed_timestamp ?? 0) + 5);
    expect(merged.stats.decoded_vehicles).toBe(16);
    expect(merged.stats.emitted_vehicles).toBe(12);
    expect(merged.stats.eligible).toBe(4);
    expect(merged.stats.stale).toBe(4);
    expect(merged.stats.invalid_geo).toBe(2);
    expect(merged.stats.issue_count).toBe(6);
    expect(merged.issues).toHaveLength(6);
  });

  it("rejects an empty merge", () => {
    expect(() => mergeSnapshots([])).toThrow();
  });
});

describe("refreshSnapshotFreshness", () => {
  it("returns the same snapshot object when nothing crossed a threshold", () => {
    const snapshot = decodeFixture();
    expect(refreshSnapshotFreshness(snapshot, 1700000101, { staleAfterSeconds: 120, futureSkewSeconds: 60 })).toBe(
      snapshot,
    );
  });

  it("marks previously fresh vehicles stale as wall-clock time advances", () => {
    const snapshot = decodeFixture();
    const beforeEligible = snapshot.vehicles.find((vehicle) => vehicle.vehicle_id === "bus-1");
    expect(beforeEligible?.is_eligible).toBe(true);

    const aged = refreshSnapshotFreshness(snapshot, 1700000101 + 31, {
      staleAfterSeconds: 120,
      futureSkewSeconds: 60,
    });
    expect(aged).not.toBe(snapshot);
    expect(aged.vehicles.find((vehicle) => vehicle.vehicle_id === "bus-1")?.is_stale).toBe(true);
    expect(aged.vehicles.find((vehicle) => vehicle.vehicle_id === "bus-1")?.is_eligible).toBe(false);
    expect(aged.stats.eligible).toBe(0);
    expect(aged.stats.stale).toBeGreaterThan(snapshot.stats.stale);
    // Original snapshot is not mutated.
    expect(snapshot.vehicles.find((vehicle) => vehicle.vehicle_id === "bus-1")?.is_eligible).toBe(true);
    expect(aged.stats.emitted_vehicles).toBe(snapshot.stats.emitted_vehicles);
  });

  it("clears a future-timestamp flag once the report timestamp catches up", () => {
    const snapshot = decodeFixture();
    // bus-future is 1700000250. At clock 1700000309 its age is 59s (inside skew).
    const caughtUp = refreshSnapshotFreshness(snapshot, 1700000309, {
      staleAfterSeconds: 120,
      futureSkewSeconds: 60,
    });
    const future = caughtUp.vehicles.find((vehicle) => vehicle.vehicle_id === "bus-future");
    expect(future?.quality_flags).not.toContain("future_timestamp");
    // Other vehicles from the same snapshot have aged past staleness.
    expect(caughtUp.vehicles.find((vehicle) => vehicle.vehicle_id === "bus-1")?.is_stale).toBe(true);
  });
});

describe("helpers", () => {
  it("derives stable endpoint ids from query category or last path segment", () => {
    expect(endpointIdFromUrl(SOURCE_URL)).toBe("rapid-bus-kl");
    expect(endpointIdFromUrl("https://api.data.gov.my/gtfs-realtime/vehicle-position/mybas-seremban-a")).toBe(
      "mybas-seremban-a",
    );
    expect(endpointIdFromUrl("not a url")).toBe("not%20a%20url");
  });

  it("creates an empty snapshot with zero stats", () => {
    const snapshot = createEmptySnapshot("ktmb", 123);
    expect(snapshot).toMatchObject({
      schema_version: "1.0.0",
      feed_id: "ktmb",
      fetched_at: 123,
      feed_timestamp: null,
      vehicles: [],
      issues: [],
    });
    expect(snapshot.stats).toEqual({
      decoded_vehicles: 0,
      emitted_vehicles: 0,
      invalid_geo: 0,
      stale: 0,
      eligible: 0,
      issue_count: 0,
    });
  });
});
