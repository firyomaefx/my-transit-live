import { describe, expect, it } from "vitest";

import {
  FeedIssueSchema,
  FeedSnapshotSchema,
  FeedStatsSchema,
  GeoStatusSchema,
  SCHEMA_VERSION,
  TripMatchMethodSchema,
  VehicleObservationSchema,
  decodeVehiclePositions,
} from "../src/index.js";
import { rapidOptions, rapidPayload } from "./helpers.js";

describe("zod models", () => {
  it("validates decoded snapshots and rejects extra fields", () => {
    const snapshot = decodeVehiclePositions(rapidPayload(), rapidOptions());
    expect(FeedSnapshotSchema.parse(snapshot)).toEqual(snapshot);
    expect(snapshot.schema_version).toBe(SCHEMA_VERSION);
    const first = snapshot.vehicles[0]!;
    expect(VehicleObservationSchema.parse(first)).toEqual(first);
    expect(() => VehicleObservationSchema.parse({ ...first, unexpected: true })).toThrow();
    expect(() => VehicleObservationSchema.parse({ ...first, lat: "3.139" })).toThrow();
    expect(() => VehicleObservationSchema.parse({ ...first, lat: Number.NaN })).toThrow();
    expect(() => VehicleObservationSchema.parse({ ...first, lat: Number.POSITIVE_INFINITY })).toThrow();
    expect(() => VehicleObservationSchema.parse({ ...first, bearing: Number.NaN })).toThrow();
    expect(() => VehicleObservationSchema.parse({ ...first, speed: Number.POSITIVE_INFINITY })).toThrow();
    expect(() => VehicleObservationSchema.parse({ ...first, geo_status: "elsewhere" })).toThrow();
    expect(() => VehicleObservationSchema.parse({ ...first, trip_match_method: "fuzzy" })).toThrow();
    expect(() => VehicleObservationSchema.parse({ ...first, vehicle_timestamp: 1.5 })).toThrow();
    expect(() => FeedStatsSchema.parse({ ...snapshot.stats, extra: 1 })).toThrow();
    expect(() => FeedIssueSchema.parse({ ...snapshot.issues[0], extra: 1 })).toThrow();
    expect(() => FeedSnapshotSchema.parse({ ...snapshot, extra: 1 })).toThrow();
  });

  it("fills model defaults on minimal input", () => {
    const snapshot = FeedSnapshotSchema.parse({
      feed_id: "demo",
      fetched_at: 1,
      stats: {
        decoded_vehicles: 0,
        emitted_vehicles: 0,
        invalid_geo: 0,
        stale: 0,
        eligible: 0,
        issue_count: 0,
      },
    });
    expect(snapshot.schema_version).toBe("1.0.0");
    expect(snapshot.feed_timestamp).toBeNull();
    expect(snapshot.vehicles).toEqual([]);
    expect(snapshot.issues).toEqual([]);

    const vehicle = VehicleObservationSchema.parse({
      feed_id: "demo",
      endpoint_id: "demo",
      source_url: "https://example.test/demo",
      lat: 3.1,
      lon: 101.7,
      fetched_at: 1,
      is_valid_geo: true,
      geo_status: "valid",
      is_stale: false,
      is_eligible: true,
    });
    expect(vehicle).toMatchObject({
      vehicle_id: null,
      vehicle_label: null,
      raw_trip_id: null,
      raw_route_id: null,
      trip_id: null,
      route_id: null,
      trip_match_method: "not_requested",
      bearing: null,
      speed: null,
      vehicle_timestamp: null,
      feed_timestamp: null,
      quality_flags: [],
    });

    const issue = FeedIssueSchema.parse({ code: "x", message: "y" });
    expect(issue.endpoint_id).toBeNull();
    expect(issue.entity_index).toBeNull();
  });

  it("exposes the enum literals", () => {
    expect(GeoStatusSchema.options).toEqual(["valid", "out_of_bounds", "unknown"]);
    expect(TripMatchMethodSchema.options).toEqual([
      "not_requested",
      "exact",
      "normalized",
      "unmatched",
      "ambiguous",
    ]);
  });
});
