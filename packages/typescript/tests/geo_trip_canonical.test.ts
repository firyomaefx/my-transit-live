import { describe, expect, it } from "vitest";

import {
  canonicalJson,
  decodeVehiclePositions,
  matchTripId,
  normalizeTripKey,
  toGeoJSON,
  type VehicleObservation,
} from "../src/index.js";
import { rapidExpected, rapidOptions, rapidPayload } from "./helpers.js";

function decodedRapid(): ReturnType<typeof decodeVehiclePositions> {
  return decodeVehiclePositions(rapidPayload(), rapidOptions());
}

describe("toGeoJSON", () => {
  it("exports eligible vehicles only by default", () => {
    const snapshot = decodedRapid();
    const geo = toGeoJSON(snapshot);
    expect(geo.type).toBe("FeatureCollection");
    expect(geo.metadata).toEqual({
      schema_version: "1.0.0",
      feed_id: "rapid-bus-kl",
      fetched_at: 1_700_000_101,
      feed_timestamp: 1_700_000_000,
      eligible_only: true,
    });
    expect(geo.features).toHaveLength(2);
    const first = geo.features[0]!;
    expect(first.type).toBe("Feature");
    expect(first.id).toBe("rapid-bus-kl:bus-1");
    expect(first.geometry).toEqual({ type: "Point", coordinates: [101.686897, 3.139] });
    expect(first.properties.vehicle_id).toBe("bus-1");
    expect(first.properties.bearing).toBe(90);
    expect(first.properties.speed).toBe(5.5);
    expect(first.properties.trip_match_method).toBe("not_requested");
    expect("lat" in first.properties).toBe(false);
    expect("lon" in first.properties).toBe(false);
    expect("lat" in first).toBe(false);

    // The anonymous eligible observation falls back to raw_trip_id then "unknown".
    expect(geo.features[1]?.id).toBe("rapid-bus-kl:unknown");
    expect(geo.features[1]?.properties.vehicle_id).toBeNull();
    expect(geo.features[1]?.geometry.coordinates).toEqual([101.699997, 3.17]);

    // Export must not mutate the source snapshot.
    expect(snapshot.vehicles[0]?.lat).toBe(3.139);
    expect(snapshot.vehicles[0]?.lon).toBe(101.686897);
  });

  it("includes flagged vehicles when requested and reports eligible_only false", () => {
    const snapshot = decodedRapid();
    const geo = toGeoJSON(snapshot, { include_ineligible: true });
    expect(geo.metadata.eligible_only).toBe(false);
    expect(geo.features).toHaveLength(6);
    expect(geo.features.map((feature) => feature.id)).toEqual([
      "rapid-bus-kl:bus-1",
      "rapid-bus-kl:bus-old",
      "rapid-bus-kl:bus-drift",
      "rapid-bus-kl:bus-nots",
      "rapid-bus-kl:bus-future",
      "rapid-bus-kl:unknown",
    ]);
    const drift = geo.features[2]!.properties;
    expect(drift.geo_status).toBe("out_of_bounds");
    expect(drift.is_eligible).toBe(false);
    expect(drift.quality_flags).toEqual(["outside_service_bbox"]);

    const camel = toGeoJSON(snapshot, { includeIneligible: true });
    expect(camel).toEqual(geo);

    const fallbackId = decodedRapid();
    const anonymousWithTrip = toGeoJSON(
      {
        ...fallbackId,
        vehicles: fallbackId.vehicles.map(
          (vehicle): VehicleObservation =>
            vehicle.vehicle_id === null
              ? { ...vehicle, raw_trip_id: "30000001_TRIP" }
              : vehicle,
        ),
      },
      { includeIneligible: true },
    );
    expect(anonymousWithTrip.features.at(-1)?.id).toBe("rapid-bus-kl:30000001_TRIP");
  });

  it("canonicalJson remains stable over exported GeoJSON", () => {
    const geo = toGeoJSON(decodedRapid());
    const json = canonicalJson(geo);
    expect(json).toContain('"geometry":{"coordinates":[101.686897,3.139],"type":"Point"}');
    expect(json).toBe(canonicalJson(JSON.parse(json)));
    expect(json).not.toContain('"bearing":90.0');
  });
});

describe("trip matching", () => {
  const active = new Set([
    "weekday_30000001_1000000855_053000_02",
    "weekend_30000001_1000000855_053000_02",
    "23102302_30000001_1000000999_070000_01",
    "daily_OTHER",
  ]);

  it("normalizes documented service-day and date prefixes", () => {
    expect(normalizeTripKey("weekend_abc")).toBe("abc");
    expect(normalizeTripKey("daily_abc")).toBe("abc");
    expect(normalizeTripKey("20261101_abc")).toBe("abc");
    expect(normalizeTripKey("weekday_weekend_daily_abc")).toBe("abc");
    expect(normalizeTripKey("abc")).toBe("abc");
    expect(normalizeTripKey("weekday_")).toBe("weekday_");
    expect(normalizeTripKey("")).toBe("");
    expect(normalizeTripKey("WEEKDAY_abc")).toBe("WEEKDAY_abc");
  });

  it("prefers exact matches, then unique prefix tails, and rejects ambiguity", () => {
    const exact = matchTripId("daily_OTHER", active);
    expect(exact).toEqual({
      trip_id: "daily_OTHER",
      method: "exact",
      candidates: ["daily_OTHER"],
    });
    const exactArray = matchTripId("daily_OTHER", [...active]);
    expect(exactArray).toEqual(exact);

    const ambiguous = matchTripId("30000001_1000000855_053000_02", active);
    expect(ambiguous).toEqual({
      trip_id: null,
      method: "ambiguous",
      candidates: [
        "weekday_30000001_1000000855_053000_02",
        "weekend_30000001_1000000855_053000_02",
      ],
    });
    expect(ambiguous.trip_id).toBeNull();

    const one = matchTripId("30000001_1000000999_070000_01", active);
    expect(one).toEqual({
      trip_id: "23102302_30000001_1000000999_070000_01",
      method: "normalized",
      candidates: ["23102302_30000001_1000000999_070000_01"],
    });

    expect(matchTripId("NO_MATCH", active)).toEqual({
      trip_id: null,
      method: "unmatched",
      candidates: [],
    });
    expect(matchTripId(null, active)).toEqual({
      trip_id: null,
      method: "unmatched",
      candidates: [],
    });
    expect(matchTripId(undefined, active).method).toBe("unmatched");
    expect(matchTripId("", active)).toEqual({
      trip_id: null,
      method: "unmatched",
      candidates: [],
    });
    expect(matchTripId("DAILY_OTHER", active).method).toBe("unmatched");
  });

  it("deduplicates candidate tails and resolves non-unique inputs conservatively", () => {
    const duplicates = [
      "weekday_abc",
      "weekend_abc",
      "daily_abc",
      "abc",
      "other_abc",
    ];
    expect(matchTripId("20261101_abc", duplicates)).toEqual({
      trip_id: null,
      method: "ambiguous",
      candidates: ["abc", "daily_abc", "weekday_abc", "weekend_abc"],
    });
    expect(matchTripId("abc", duplicates)).toEqual({
      trip_id: "abc",
      method: "exact",
      candidates: ["abc"],
    });
    expect(matchTripId("abc", ["daily_abc"])).toEqual({
      trip_id: "daily_abc",
      method: "normalized",
      candidates: ["daily_abc"],
    });
    expect(matchTripId("__", ["a", "b"]).method).toBe("unmatched");
    expect(matchTripId("", [])).toEqual({ trip_id: null, method: "unmatched", candidates: [] });
  });
});

describe("canonical JSON", () => {
  it("sorts keys and normalizes integral floats exactly like Python", () => {
    expect(canonicalJson({ z: 1.0, a: [0.0, -0.0] })).toBe('{"a":[0,0],"z":1}');
    expect(canonicalJson({ b: 1, a: { d: 2.0, c: [3.0, 4.5] } })).toBe(
      '{"a":{"c":[3,4.5],"d":2},"b":1}',
    );
    expect(canonicalJson({ present: true, missing: null, text: "é\n\"x\"" })).toBe(
      '{"missing":null,"present":true,"text":"é\\n\\"x\\""}',
    );
    expect(canonicalJson([1.0, 2.5, -3.0, 1e-7])).toBe("[1,2.5,-3,1e-7]");
  });

  it("does not alter the canonical golden with non-integral coordinates", () => {
    const snapshot = decodedRapid();
    const expected = rapidExpected();
    expect(canonicalJson(snapshot)).toBe(expected);
    // Re-parsing canonical output must be a fixed point.
    expect(canonicalJson(JSON.parse(canonicalJson(snapshot)))).toBe(expected);
  });

  it("rejects non-finite numbers anywhere in the value", () => {
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => canonicalJson({ value })).toThrow("Canonical JSON does not permit non-finite numbers");
      expect(() => canonicalJson([1, { nested: value }])).toThrow(
        "Canonical JSON does not permit non-finite numbers",
      );
    }
  });

  it("omits undefined object members like JSON.stringify", () => {
    expect(canonicalJson({ b: undefined, a: 1 })).toBe('{"a":1}');
  });
});
