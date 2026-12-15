import { describe, expect, it } from "vitest";

import {
  FeedDecodeError,
  canonicalJson,
  decodeVehiclePositions,
  mergeSnapshots,
  type VehicleObservation,
} from "../src/index.js";
import {
  RAPID_BBOX,
  RAPID_URL,
  encodeFeed,
  rapidExpected,
  rapidOptions,
  rapidPayload,
} from "./helpers.js";

function byVehicleId(snapshot: ReturnType<typeof decodeVehiclePositions>, id: string | null): VehicleObservation {
  const found = snapshot.vehicles.find((vehicle) => vehicle.vehicle_id === id);
  if (!found) throw new Error(`No vehicle with id ${String(id)}`);
  return found;
}

describe("decodeVehiclePositions parity with the Python SDK", () => {
  it("matches rapid-bus-kl.expected.json byte for byte via canonicalJson", () => {
    const snapshot = decodeVehiclePositions(rapidPayload(), rapidOptions());
    const expected = rapidExpected();
    expect(canonicalJson(snapshot)).toBe(expected);
    expect(canonicalJson(snapshot)).toContain('"bearing":90');
    expect(JSON.parse(canonicalJson(snapshot))).toEqual(JSON.parse(expected));

    expect(snapshot.feed_id).toBe("rapid-bus-kl");
    expect(snapshot.fetched_at).toBe(1_700_000_101);
    expect(snapshot.feed_timestamp).toBe(1_700_000_000);
    expect(snapshot.schema_version).toBe("1.0.0");
    expect(snapshot.stats).toEqual({
      decoded_vehicles: 8,
      emitted_vehicles: 6,
      invalid_geo: 1,
      stale: 2,
      eligible: 2,
      issue_count: 3,
    });
    expect(snapshot.issues.map((issue) => issue.code)).toEqual([
      "non_vehicle_entity",
      "missing_position",
      "invalid_coordinates",
    ]);
    expect(snapshot.issues[2]?.message).toBe(
      "Coordinates (95.0, 101.699997) are outside WGS84 bounds; skipped.",
    );
    expect(snapshot.issues.map((issue) => issue.entity_index)).toEqual([5, 6, 7]);
    expect(snapshot.issues.every((issue) => issue.endpoint_id === "rapid-bus-kl")).toBe(true);
  });

  it("applies quality flags, eligibility, ordering and raw trip metadata", () => {
    const snapshot = decodeVehiclePositions(rapidPayload(), rapidOptions());
    const fresh = byVehicleId(snapshot, "bus-1");
    expect(fresh.is_eligible).toBe(true);
    expect(fresh.is_stale).toBe(false);
    expect(fresh.bearing).toBe(90);
    expect(fresh.speed).toBe(5.5);
    expect(fresh.lat).toBe(3.139);
    expect(fresh.lon).toBe(101.686897);
    expect(fresh.trip_match_method).toBe("not_requested");
    expect(fresh.trip_id).toBeNull();
    expect(fresh.raw_trip_id).toBe("30000001_1000000855_053000_02");
    expect(fresh.raw_route_id).toBe("R1");
    expect(fresh.route_id).toBe("R1");
    expect(fresh.vehicle_label).toBe("Rapid 1");
    expect(fresh.quality_flags).toEqual([]);

    const stale = byVehicleId(snapshot, "bus-old");
    expect(stale.is_stale).toBe(true);
    expect(stale.is_eligible).toBe(false);
    expect(stale.vehicle_label).toBeNull();
    expect(stale.lat).toBe(3.14);
    expect(stale.lon).toBe(101.690002);
    expect(stale.vehicle_timestamp).toBe(1_699_999_800);
    expect(stale.quality_flags).toEqual(["stale_timestamp"]);
    expect(stale.bearing).toBeNull();
    expect(stale.speed).toBeNull();

    const drift = byVehicleId(snapshot, "bus-drift");
    expect(drift.geo_status).toBe("out_of_bounds");
    expect(drift.is_valid_geo).toBe(false);
    expect(drift.is_eligible).toBe(false);
    expect(drift.quality_flags).toEqual(["outside_service_bbox"]);
    expect(drift.raw_route_id).toBe("R2");
    expect(drift.route_id).toBe("R2");
    expect(drift.raw_trip_id).toBeNull();

    const noTimestamp = byVehicleId(snapshot, "bus-nots");
    expect(noTimestamp.is_stale).toBe(true);
    expect(noTimestamp.is_eligible).toBe(false);
    expect(noTimestamp.vehicle_timestamp).toBeNull();
    expect(noTimestamp.quality_flags).toEqual(["missing_timestamp", "stale_timestamp"]);

    const future = byVehicleId(snapshot, "bus-future");
    expect(future.is_stale).toBe(false);
    expect(future.is_eligible).toBe(false);
    expect(future.vehicle_timestamp).toBe(1_700_000_250);
    expect(future.quality_flags).toEqual(["future_timestamp"]);

    const anonymous = byVehicleId(snapshot, null);
    expect(anonymous.vehicle_id).toBeNull();
    expect(anonymous.vehicle_label).toBeNull();
    expect(anonymous.quality_flags).toEqual(["missing_vehicle_id"]);
    expect(anonymous.is_eligible).toBe(true);
    expect(anonymous.lat).toBe(3.17);
    expect(anonymous.lon).toBe(101.699997);

    expect(snapshot.vehicles.map((vehicle) => vehicle.vehicle_id)).toEqual([
      "bus-1",
      "bus-old",
      "bus-drift",
      "bus-nots",
      "bus-future",
      null,
    ]);
  });

  it("supports camelCase option aliases and explicit null bbox", () => {
    const expected = rapidExpected();
    const camel = decodeVehiclePositions(rapidPayload(), {
      feedId: "rapid-bus-kl",
      sourceUrl: RAPID_URL,
      fetchedAt: 1_700_000_101,
      bbox: RAPID_BBOX,
    });
    expect(canonicalJson(camel)).toBe(expected);
    const mixed = decodeVehiclePositions(rapidPayload(), rapidOptions({ bbox: null }));
    expect(mixed.stats.eligible).toBe(0);
    expect(mixed.stats.invalid_geo).toBe(6);
    expect(mixed.vehicles.every((vehicle) => vehicle.geo_status === "unknown")).toBe(true);
    expect(mixed.vehicles.every((vehicle) => !vehicle.is_valid_geo)).toBe(true);
    expect(
      mixed.vehicles.every((vehicle) => vehicle.quality_flags.includes("unknown_service_bbox")),
    ).toBe(true);
  });

  it("uses an unknown service bbox only when no bbox is supplied", () => {
    for (const bbox of [undefined, null]) {
      const snapshot = decodeVehiclePositions(
        rapidPayload(),
        rapidOptions({ feed_id: "x", source_url: "https://example.test/vehicle-position/ktmb", bbox }),
      );
      expect(snapshot.feed_id).toBe("x");
      expect(snapshot.vehicles.every((vehicle) => vehicle.endpoint_id === "ktmb")).toBe(true);
      expect(snapshot.vehicles.every((vehicle) => vehicle.geo_status === "unknown")).toBe(true);
      expect(snapshot.vehicles.every((vehicle) => !vehicle.is_valid_geo)).toBe(true);
      expect(
        snapshot.vehicles.every((vehicle) => vehicle.quality_flags.includes("unknown_service_bbox")),
      ).toBe(true);
    }
    const known = decodeVehiclePositions(
      rapidPayload(),
      rapidOptions({ feed_id: "x", source_url: "https://example.test/vehicle-position/ktmb" }),
    );
    expect(known.vehicles[0]?.is_valid_geo).toBe(true);
    expect(known.vehicles[0]?.geo_status).toBe("valid");
  });
});

describe("decode boundaries and timestamp thresholds", () => {
  it("accepts inclusive bbox boundaries and rejects just-outside positions", () => {
    // Use exactly float32-representable bounds so the six-decimal rounding does
    // not move the boundary itself (101.2f rounds to 101.199997).
    const bbox = [101.0, 2.5, 102.0, 3.5] as const;
    const payload = encodeFeed(
      [
        {
          id: "min-corner",
          vehicle: {
            id: "min",
            position: { latitude: 2.5, longitude: 101.0 },
            timestamp: 1_700_000_000,
          },
        },
        {
          id: "max-corner",
          vehicle: {
            id: "max",
            position: { latitude: 3.5, longitude: 102.0 },
            timestamp: 1_700_000_000,
          },
        },
        {
          id: "outside",
          vehicle: {
            id: "out",
            position: { latitude: 3.500001, longitude: 102.00001 },
            timestamp: 1_700_000_000,
          },
        },
      ],
      1_700_000_000,
    );
    const snapshot = decodeVehiclePositions(
      payload,
      rapidOptions({ fetched_at: 1_700_000_000, bbox }),
    );
    expect(snapshot.vehicles.map((vehicle) => vehicle.vehicle_id)).toEqual(["min", "max", "out"]);
    expect(snapshot.vehicles[0]).toMatchObject({
      lat: 2.5,
      lon: 101,
      geo_status: "valid",
      is_valid_geo: true,
      is_eligible: true,
    });
    expect(snapshot.vehicles[1]).toMatchObject({
      lat: 3.5,
      lon: 102,
      geo_status: "valid",
      is_valid_geo: true,
      is_eligible: true,
    });
    expect(snapshot.vehicles[2]).toMatchObject({
      lat: 3.500001,
      lon: 102.000008,
      geo_status: "out_of_bounds",
      is_valid_geo: false,
      is_eligible: false,
      quality_flags: ["outside_service_bbox"],
    });
    expect(snapshot.stats).toMatchObject({ eligible: 2, invalid_geo: 1 });
  });

  it("rounds positive and negative float32 coordinates to six decimals like Python", () => {
    const payload = encodeFeed(
      [
        {
          id: "negative",
          vehicle: {
            id: "south-west",
            position: { latitude: -3.139, longitude: -101.6869, bearing: 0 },
            timestamp: 1_700_000_000,
          },
        },
        {
          id: "outside-negative",
          vehicle: {
            id: "far-south",
            position: { latitude: -45.1234567, longitude: -101.6869 },
            timestamp: 1_700_000_000,
          },
        },
      ],
      1_700_000_000,
    );
    const snapshot = decodeVehiclePositions(
      payload,
      rapidOptions({
        fetched_at: 1_700_000_000,
        bbox: [-102, -4, -101, -3],
      }),
    );
    expect(snapshot.vehicles[0]).toMatchObject({
      lat: -3.139,
      lon: -101.686897,
      bearing: 0,
      is_valid_geo: true,
      is_eligible: true,
    });
    expect(snapshot.vehicles[1]).toMatchObject({
      lat: -45.123455,
      lon: -101.686897,
      geo_status: "out_of_bounds",
      is_eligible: false,
      quality_flags: ["outside_service_bbox"],
    });
  });

  it("applies stale >120s and future skew >60s as strict boundaries", () => {
    const timestamp = 1_700_000_000;
    const payload = encodeFeed(
      [
        {
          id: "a",
          vehicle: {
            id: "exact-now",
            position: { latitude: 3.1, longitude: 101.7 },
            timestamp,
          },
        },
        {
          id: "b",
          vehicle: {
            id: "stale-boundary",
            position: { latitude: 3.1, longitude: 101.7 },
            timestamp,
          },
        },
        {
          id: "c",
          vehicle: {
            id: "too-future",
            position: { latitude: 3.1, longitude: 101.7 },
            timestamp: timestamp + 61,
          },
        },
        {
          id: "d",
          vehicle: {
            id: "future-boundary",
            position: { latitude: 3.1, longitude: 101.7 },
            timestamp: timestamp + 60,
          },
        },
      ],
      timestamp,
    );
    const at = (fetchedAt: number) =>
      decodeVehiclePositions(payload, rapidOptions({ fetched_at: fetchedAt }));

    // fetched_at = timestamp + 120: age == 120 is not stale (strict > 120).
    const atStaleBoundary = at(timestamp + 120);
    expect(atStaleBoundary.vehicles[0]?.is_stale).toBe(false);
    expect(atStaleBoundary.vehicles[0]?.is_eligible).toBe(true);
    expect(atStaleBoundary.vehicles[1]).toMatchObject({
      is_stale: false,
      is_eligible: true,
      quality_flags: [],
    });
    // timestamp+60 is only 60s old here, still fresh; timestamp+61 is 61s old.
    expect(atStaleBoundary.vehicles[2]?.is_stale).toBe(false);
    expect(atStaleBoundary.vehicles[3]?.is_stale).toBe(false);

    // fetched_at = timestamp + 121: the exact timestamp is now stale.
    const justStale = at(timestamp + 121);
    expect(justStale.vehicles[0]).toMatchObject({
      is_stale: true,
      is_eligible: false,
      quality_flags: ["stale_timestamp"],
    });

    // fetched_at = timestamp - 60: entity a is exactly 60s ahead and tolerated.
    const atFutureBoundary = at(timestamp - 60);
    expect(atFutureBoundary.vehicles[0]).toMatchObject({
      is_stale: false,
      is_eligible: true,
      quality_flags: [],
    });
    expect(atFutureBoundary.vehicles[3]).toMatchObject({
      vehicle_timestamp: timestamp + 60,
      is_stale: false,
      is_eligible: false,
      quality_flags: ["future_timestamp"],
    });

    // fetched_at = timestamp - 61: entity a is 61s ahead, so >60s skew is flagged.
    const futureOver = at(timestamp - 61);
    expect(futureOver.vehicles[0]).toMatchObject({
      vehicle_timestamp: timestamp,
      is_stale: false,
      is_eligible: false,
      quality_flags: ["future_timestamp"],
    });
    expect(futureOver.vehicles[3]).toMatchObject({
      is_eligible: false,
      quality_flags: ["future_timestamp"],
    });
    // timestamp+61 viewed from timestamp-61 is 122s ahead too.
    expect(futureOver.vehicles[2]).toMatchObject({
      is_stale: false,
      is_eligible: false,
      quality_flags: ["future_timestamp"],
    });
  });

  it("honours configurable stale and future thresholds", () => {
    const payload = encodeFeed(
      [
        {
          id: "a",
          vehicle: {
            id: "v",
            position: { latitude: 3.1, longitude: 101.7 },
            timestamp: 1_000,
          },
        },
      ],
      1_000,
    );
    const snapshot = decodeVehiclePositions(
      payload,
      rapidOptions({
        fetched_at: 1_001,
        stale_after_seconds: 5,
        future_skew_seconds: 0,
      }),
    );
    expect(snapshot.vehicles[0]).toMatchObject({
      is_stale: false,
      is_eligible: true,
      quality_flags: [],
    });
    const future = decodeVehiclePositions(payload, rapidOptions({ fetched_at: 999, future_skew_seconds: 0 }));
    expect(future.vehicles[0]?.quality_flags).toEqual(["future_timestamp"]);
    expect(future.vehicles[0]?.is_eligible).toBe(false);
  });

  it("handles missing header/vehicle timestamps, zero-valued fields and empty descriptors", () => {
    const payload = encodeFeed([
      {
        id: "e1",
        vehicle: {
          id: "zero-values",
          position: { latitude: 0, longitude: 0, bearing: 0, speed: 0 },
          timestamp: 0,
        },
      },
      {
        id: "e2",
        vehicle: {
          id: "explicit-zero-timestamp",
          position: { latitude: 0.5, longitude: 0.5 },
          timestamp: 1_700_000_000,
        },
      },
      {
        id: "e3",
        vehicle: {
          id: "",
          label: "",
          position: { latitude: 0.5, longitude: 0.5 },
          timestamp: 1_700_000_000,
        },
      },
      {
        id: "e4",
        vehicle: {
          id: "valid-without-header-timestamp",
          position: { latitude: 0.5, longitude: 0.5 },
          timestamp: 1_700_000_000,
        },
      },
    ]);
    const snapshot = decodeVehiclePositions(payload, {
      feed_id: "custom",
      source_url: "https://example.test/vehicle-position/custom?category=custom-feed",
      fetched_at: 1_700_000_101,
      bbox: [-1, -1, 1, 1],
    });
    expect(snapshot.feed_timestamp).toBeNull();
    expect(snapshot.feed_id).toBe("custom");
    expect(snapshot.vehicles.every((vehicle) => vehicle.endpoint_id === "custom-feed")).toBe(true);
    expect(snapshot.vehicles.every((vehicle) => vehicle.feed_timestamp === null)).toBe(true);

    const zero = snapshot.vehicles[0]!;
    expect(zero).toMatchObject({
      vehicle_id: "zero-values",
      lat: 0,
      lon: 0,
      bearing: 0,
      speed: 0,
      vehicle_timestamp: null,
      is_valid_geo: true,
      geo_status: "valid",
      is_stale: true,
      is_eligible: false,
      quality_flags: ["missing_timestamp", "stale_timestamp"],
    });
    expect(Object.is(zero.bearing, 0)).toBe(true);
    expect(Object.is(zero.speed, 0)).toBe(true);

    const descriptorEmpty = snapshot.vehicles[2]!;
    expect(descriptorEmpty.vehicle_id).toBeNull();
    expect(descriptorEmpty.vehicle_label).toBeNull();
    expect(descriptorEmpty.quality_flags).toEqual(["missing_vehicle_id"]);
    expect(snapshot.stats).toEqual({
      decoded_vehicles: 4,
      emitted_vehicles: 4,
      invalid_geo: 0,
      stale: 1,
      eligible: 3,
      issue_count: 0,
    });
  });

  it("treats non-finite coordinates as invalid_coordinates issues", () => {
    // protobufjs' encoder writes NaN for absent required Position floats, which
    // mirrors a wire payload carrying NaN: not a valid WGS84 location.
    const payload = encodeFeed([
      { id: "no-lat", vehicle: { id: "v1", position: { longitude: 101.7 }, timestamp: 1_700_000_000 } },
      { id: "no-lon", vehicle: { id: "v2", position: { latitude: 3.1 }, timestamp: 1_700_000_000 } },
      { id: "empty-pos", vehicle: { id: "v3", position: {}, timestamp: 1_700_000_000 } },
    ]);
    const snapshot = decodeVehiclePositions(payload, rapidOptions());
    expect(snapshot.vehicles).toHaveLength(0);
    expect(snapshot.stats).toEqual({
      decoded_vehicles: 3,
      emitted_vehicles: 0,
      invalid_geo: 0,
      stale: 0,
      eligible: 0,
      issue_count: 3,
    });
    expect(snapshot.issues).toEqual([
      {
        code: "invalid_coordinates",
        message: "Coordinates (nan, 101.699997) are outside WGS84 bounds; skipped.",
        endpoint_id: "rapid-bus-kl",
        entity_index: 0,
      },
      {
        code: "invalid_coordinates",
        message: "Coordinates (3.1, nan) are outside WGS84 bounds; skipped.",
        endpoint_id: "rapid-bus-kl",
        entity_index: 1,
      },
      {
        code: "invalid_coordinates",
        message: "Coordinates (nan, nan) are outside WGS84 bounds; skipped.",
        endpoint_id: "rapid-bus-kl",
        entity_index: 2,
      },
    ]);
  });

  it("rejects malformed protobuf as a typed FeedDecodeError", () => {
    let caught: unknown;
    try {
      decodeVehiclePositions(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff]), {
        feed_id: "x",
        source_url: "https://example.test/ktmb",
        fetched_at: 1,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(FeedDecodeError);
    expect((caught as FeedDecodeError).feed_id).toBe("x");
    expect((caught as FeedDecodeError).feedId).toBe("x");
    expect((caught as Error).message).toContain("Invalid GTFS-Realtime payload:");
    expect((caught as Error).name).toBe("FeedDecodeError");
  });

  it("rejects an empty payload because the required header is missing", () => {
    expect(() =>
      decodeVehiclePositions(new Uint8Array(), {
        feed_id: "empty",
        source_url: "https://example.test/vehicle-position/empty",
        fetched_at: 1_700_000_101,
        bbox: RAPID_BBOX,
      }),
    ).toThrow(FeedDecodeError);
  });
});

describe("mergeSnapshots", () => {
  it("merges Seremban endpoints without losing source IDs", () => {
    const urlA = "https://api.data.gov.my/gtfs-realtime/vehicle-position/mybas-seremban-a";
    const urlB = "https://api.data.gov.my/gtfs-realtime/vehicle-position/mybas-seremban-b";
    const snapA = decodeVehiclePositions(
      rapidPayload(),
      rapidOptions({ feed_id: "mybas-seremban", source_url: urlA, fetched_at: 100, bbox: null }),
    );
    const snapB = decodeVehiclePositions(
      rapidPayload(),
      rapidOptions({ feed_id: "mybas-seremban", source_url: urlB, fetched_at: 200, bbox: null }),
    );
    const merged = mergeSnapshots([snapA, snapB]);
    expect(merged.feed_id).toBe("mybas-seremban");
    expect(merged.fetched_at).toBe(200);
    expect(merged.feed_timestamp).toBe(1_700_000_000);
    expect(new Set(merged.vehicles.map((vehicle) => vehicle.endpoint_id))).toEqual(
      new Set(["mybas-seremban-a", "mybas-seremban-b"]),
    );
    expect(merged.vehicles).toHaveLength(12);
    expect(merged.issues).toHaveLength(6);
    expect(merged.stats).toEqual({
      decoded_vehicles: 16,
      emitted_vehicles: 12,
      invalid_geo: 12,
      stale: 2,
      eligible: 0,
      issue_count: 6,
    });
    expect(mergeSnapshots([snapA])).toBe(snapA);
    expect(() => mergeSnapshots([])).toThrow("At least one snapshot is required");
  });

  it("works with a single bbox-valid snapshot and handles null feed timestamps", () => {
    const snap = decodeVehiclePositions(rapidPayload(), rapidOptions());
    expect(mergeSnapshots([snap])).toBe(snap);
    const noHeader = decodeVehiclePositions(
      encodeFeed([
        {
          id: "a",
          vehicle: {
            id: "v",
            position: { latitude: 3.1, longitude: 101.7 },
            timestamp: 1_700_000_000,
          },
        },
      ]),
      rapidOptions(),
    );
    expect(noHeader.feed_timestamp).toBeNull();
    const merged = mergeSnapshots([noHeader, { ...snap, fetched_at: 1_700_000_500 }]);
    expect(merged.feed_timestamp).toBe(1_700_000_000);
    expect(merged.fetched_at).toBe(1_700_000_500);
  });
});
