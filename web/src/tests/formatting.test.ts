import { describe, expect, it } from "vitest";
import {
  describeVehicle,
  flagLabel,
  formatBearing,
  formatClock,
  formatCoordinates,
  formatDurationShort,
  formatInterval,
  formatIsoDateTime,
  formatPercentFromRatio,
  formatRelative,
  formatSpeed,
  pluralize,
} from "../lib/formatting";
import { decodeVehiclePositions } from "../lib/decode";
import { readFileSync } from "node:fs";
import type { VehicleObservation } from "../lib/types";

const NOW_MS = 1700000101_000;

describe("time formatting", () => {
  it("formats Unix seconds in Malaysian time with explicit MYT", () => {
    expect(formatClock(1700000000, { seconds: true })).toBe("06:13:20 MYT");
    expect(formatClock(1700000000)).toBe("06:13 MYT");
    expect(formatClock(null)).toBe("—");
  });

  it("formats ISO scorecard timestamps and handles missing values", () => {
    expect(formatIsoDateTime(null)).toBe("Not yet generated");
    expect(formatIsoDateTime("2026-01-02T03:04:05Z")).toContain("02 Jan 2026");
    expect(formatIsoDateTime("2026-01-02T03:04:05Z")).toContain("11:04:05");
    expect(formatIsoDateTime("not a date")).toBe("not a date");
  });

  it("formats relative ages in both directions", () => {
    expect(formatRelative(1700000100, NOW_MS)).toBe("just now");
    expect(formatRelative(1700000099, NOW_MS)).toBe("just now");
    expect(formatRelative(1700000059, NOW_MS)).toBe("42s ago");
    expect(formatRelative(1700000101 - 180, NOW_MS)).toBe("3m ago");
    expect(formatRelative(1700000101 - 7200, NOW_MS)).toBe("2h ago");
    expect(formatRelative(1700000101 - 2 * 86400, NOW_MS)).toBe("2d ago");
    expect(formatRelative(1700000101 + 180, NOW_MS)).toBe("in 3m");
    expect(formatRelative(null, NOW_MS)).toBe("No timestamp");
  });

  it("formats intervals and durations for threshold copy", () => {
    expect(formatInterval(45_000)).toBe("45 seconds");
    expect(formatInterval(60_000)).toBe("1 minute");
    expect(formatInterval(120_000)).toBe("2 minutes");
    expect(formatDurationShort(60)).toBe("1 minute");
    expect(formatDurationShort(120)).toBe("2 minutes");
    expect(formatDurationShort(90)).toBe("1.5 minutes");
  });
});

describe("vehicle formatting", () => {
  it("formats coordinates with hemispheres", () => {
    expect(formatCoordinates(3.139, 101.6869)).toBe("3.1390°N, 101.6869°E");
    expect(formatCoordinates(-6.2, -106.8)).toBe("6.2000°S, 106.8000°W");
  });

  it("converts GTFS speed from m/s to km/h and normalizes bearing", () => {
    expect(formatSpeed(5.5)).toBe("20 km/h");
    expect(formatSpeed(0)).toBe("0 km/h");
    expect(formatSpeed(null)).toBe("—");
    expect(formatBearing(90)).toBe("90°");
    expect(formatBearing(450)).toBe("90°");
    expect(formatBearing(-10)).toBe("350°");
    expect(formatBearing(null)).toBe("—");
  });

  it("formats ratios and counts", () => {
    expect(formatPercentFromRatio(0.9)).toBe("90%");
    expect(formatPercentFromRatio(0.873)).toBe("87.3%");
    expect(pluralize(1, "vehicle")).toBe("1 vehicle");
    expect(pluralize(2, "vehicle")).toBe("2 vehicles");
  });

  it("maps quality flags to human labels", () => {
    expect(flagLabel("outside_service_bbox")).toBe("Outside service area");
    expect(flagLabel("custom_flag")).toBe("Custom flag");
  });
});

describe("describeVehicle", () => {
  const bytes = new Uint8Array(
    readFileSync(new URL("./fixtures/rapid-bus-kl.vehicle.pb", import.meta.url)),
  );
  const snapshot = decodeVehiclePositions(bytes, {
    feedId: "rapid-bus-kl",
    sourceUrl: "https://api.data.gov.my/gtfs-realtime/vehicle-position/prasarana?category=rapid-bus-kl",
    fetchedAt: 1700000101,
    bbox: [101.2, 2.7, 102.0, 3.4],
  });
  const byId = new Map<string, VehicleObservation>(
    snapshot.vehicles.map((vehicle) => [vehicle.vehicle_id ?? "missing", vehicle]),
  );

  it("assigns tone and human label by primary status", () => {
    expect(describeVehicle(byId.get("bus-1")!)).toMatchObject({ tone: "live", label: "In service" });
    expect(describeVehicle(byId.get("bus-old")!)).toMatchObject({ tone: "warn", label: "Stale" });
    expect(describeVehicle(byId.get("bus-drift")!)).toMatchObject({ tone: "danger", label: "Out of bounds" });
    expect(describeVehicle(byId.get("bus-future")!)).toMatchObject({ tone: "warn", label: "Future timestamp" });
    expect(describeVehicle(byId.get("missing")!)).toMatchObject({ tone: "live", label: "In service" });
    expect(describeVehicle(byId.get("missing")!).flags).toContain("No vehicle ID");
    expect(describeVehicle(byId.get("bus-nots")!).flags).toContain("No timestamp");
  });
});
