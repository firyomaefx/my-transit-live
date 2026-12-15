import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import {
  SCHEMA_VERSION,
  type FeedIssue,
  type FeedSnapshot,
  type FeedStats,
  type VehicleObservation,
} from "./types";

const DEFAULT_STALE_AFTER_SECONDS = 120;
const DEFAULT_FUTURE_SKEW_SECONDS = 60;

/** Thrown when a payload cannot be read as a GTFS-Realtime FeedMessage at the wire level. */
export class FeedDecodeError extends Error {
  readonly feedId: string;

  constructor(feedId: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "FeedDecodeError";
    this.feedId = feedId;
  }
}

export interface DecodeVehiclePositionsOptions {
  feedId: string;
  sourceUrl: string;
  fetchedAt: number;
  bbox?: readonly [number, number, number, number] | null;
  staleAfterSeconds?: number;
  futureSkewSeconds?: number;
}

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null;
}

/**
 * protobufjs stores only fields that were present on the wire as own properties
 * (defaults live on the prototype). Own-property checks let us tell "absent"
 * apart from a legitimate zero such as latitude 0 or bearing 0.
 */
function own(object: unknown, key: string): unknown {
  if (!isRecord(object) || !Object.prototype.hasOwnProperty.call(object, key)) return undefined;
  return object[key];
}

function ownRecord(object: unknown, key: string): UnknownRecord | null {
  const value = own(object, key);
  return isRecord(value) ? value : null;
}

/** Convert protobufjs int64/uint64 values (Long, number, numeric string, bigint) to a safe integer. */
function toInteger(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  let numeric: number;
  if (typeof value === "number") {
    numeric = value;
  } else if (typeof value === "bigint") {
    numeric = Number(value);
  } else if (typeof value === "string" && value.trim() !== "") {
    numeric = Number(value);
  } else if (isRecord(value) && typeof value.toNumber === "function") {
    numeric = Number((value.toNumber as () => number).call(value));
  } else {
    numeric = Number(value);
  }
  if (!Number.isFinite(numeric)) return null;
  return Math.trunc(numeric);
}

function optionalFiniteNumber(object: unknown, key: string): number | null {
  const value = own(object, key);
  if (value === undefined || value === null) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function presentString(object: unknown, key: string): string | null {
  const value = own(object, key);
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/**
 * GTFS-Realtime coordinates are float32. Rounding to 6 decimal places (about
 * 0.1 m) removes binary noise and matches the SDK/pipeline's deterministic output.
 */
export function roundCoordinate(value: number, digits = 6): number {
  const factor = 10 ** digits;
  const rounded = Math.round((value + Math.sign(value) * Number.EPSILON) * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Format like Python's repr for whole floats ("95.0"), used only for human-readable issue messages. */
function formatCoordinateForMessage(value: number): string {
  return Number.isInteger(value) ? value.toFixed(1) : String(value);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedUnique(values: string[]): string[] {
  return Array.from(new Set(values)).sort(compareStrings);
}

export function endpointIdFromUrl(url: string): string {
  try {
    const parsed = new URL(url, "https://api.data.gov.my");
    const category = parsed.searchParams.get("category");
    if (category) return category;
    const parts = parsed.pathname.split("/").filter(Boolean);
    return parts.length > 0 ? parts[parts.length - 1] : "unknown";
  } catch {
    return "unknown";
  }
}

function emptyStats(): FeedStats {
  return {
    decoded_vehicles: 0,
    emitted_vehicles: 0,
    invalid_geo: 0,
    stale: 0,
    eligible: 0,
    issue_count: 0,
  };
}

/**
 * Decode one GTFS-Realtime vehicle-position payload and apply deterministic
 * quality enrichment. Wire-level failures raise FeedDecodeError; bad individual
 * records become `issues` and never fail the whole feed.
 */
export function decodeVehiclePositions(
  payload: Uint8Array | ArrayBuffer,
  options: DecodeVehiclePositionsOptions,
): FeedSnapshot {
  const {
    feedId,
    sourceUrl,
    fetchedAt,
    bbox = null,
    staleAfterSeconds = DEFAULT_STALE_AFTER_SECONDS,
    futureSkewSeconds = DEFAULT_FUTURE_SKEW_SECONDS,
  } = options;

  const bytes = payload instanceof Uint8Array ? payload : new Uint8Array(payload);
  let message: unknown;
  try {
    message = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(bytes);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Unknown protobuf error";
    throw new FeedDecodeError(feedId, `Invalid GTFS-Realtime payload: ${detail}`, { cause: error });
  }

  const endpointId = endpointIdFromUrl(sourceUrl);
  const header = ownRecord(message, "header");
  const rawHeaderTimestamp = header ? toInteger(own(header, "timestamp")) : null;
  const feedTimestamp = rawHeaderTimestamp !== null && rawHeaderTimestamp > 0 ? rawHeaderTimestamp : null;

  const rawEntities = own(message, "entity");
  const entities: unknown[] = Array.isArray(rawEntities) ? rawEntities : [];

  const issues: FeedIssue[] = [];
  const vehicles: VehicleObservation[] = [];
  let decoded = 0;

  entities.forEach((entity, index) => {
    const vehicle = ownRecord(entity, "vehicle");
    if (!vehicle) {
      issues.push({
        code: "non_vehicle_entity",
        message: "Entity has no vehicle payload; skipped.",
        endpoint_id: endpointId,
        entity_index: index,
      });
      return;
    }
    decoded += 1;

    const position = ownRecord(vehicle, "position");
    if (!position) {
      issues.push({
        code: "missing_position",
        message: "Vehicle has no position; skipped.",
        endpoint_id: endpointId,
        entity_index: index,
      });
      return;
    }

    const rawLat = optionalFiniteNumber(position, "latitude");
    const rawLon = optionalFiniteNumber(position, "longitude");
    if (rawLat === null || rawLon === null) {
      issues.push({
        code: "missing_position",
        message: "Position lacks latitude or longitude; skipped.",
        endpoint_id: endpointId,
        entity_index: index,
      });
      return;
    }

    const lat = roundCoordinate(rawLat);
    const lon = roundCoordinate(rawLon);
    if (!(Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180)) {
      issues.push({
        code: "invalid_coordinates",
        message: `Coordinates (${formatCoordinateForMessage(lat)}, ${formatCoordinateForMessage(lon)}) are outside WGS84 bounds; skipped.`,
        endpoint_id: endpointId,
        entity_index: index,
      });
      return;
    }

    const rawVehicleTimestamp = toInteger(own(vehicle, "timestamp"));
    const timestamp = rawVehicleTimestamp !== null && rawVehicleTimestamp > 0 ? rawVehicleTimestamp : null;

    const flags: string[] = [];
    let isStale: boolean;
    if (timestamp === null) {
      isStale = true;
      flags.push("missing_timestamp", "stale_timestamp");
    } else {
      const age = fetchedAt - timestamp;
      isStale = age > staleAfterSeconds;
      if (isStale) flags.push("stale_timestamp");
      if (age < -futureSkewSeconds) flags.push("future_timestamp");
    }

    let geoStatus: VehicleObservation["geo_status"];
    let isValidGeo: boolean;
    if (!bbox) {
      geoStatus = "unknown";
      isValidGeo = false;
      flags.push("unknown_service_bbox");
    } else {
      const [minLon, minLat, maxLon, maxLat] = bbox;
      isValidGeo = minLon <= lon && lon <= maxLon && minLat <= lat && lat <= maxLat;
      geoStatus = isValidGeo ? "valid" : "out_of_bounds";
      if (!isValidGeo) flags.push("outside_service_bbox");
    }

    const descriptor = ownRecord(vehicle, "vehicle");
    const vehicleId = descriptor ? presentString(descriptor, "id") : null;
    const vehicleLabel = descriptor ? presentString(descriptor, "label") : null;
    if (!vehicleId) flags.push("missing_vehicle_id");

    const isEligible = isValidGeo && !isStale && !flags.includes("future_timestamp");

    const trip = ownRecord(vehicle, "trip");
    const rawTripId = trip ? presentString(trip, "tripId") : null;
    const rawRouteId = trip ? presentString(trip, "routeId") : null;

    vehicles.push({
      uid: `${feedId}:${endpointId}:${index}:${vehicleId ?? "anon"}`,
      feed_id: feedId,
      endpoint_id: endpointId,
      source_url: sourceUrl,
      vehicle_id: vehicleId,
      vehicle_label: vehicleLabel,
      raw_trip_id: rawTripId,
      raw_route_id: rawRouteId,
      trip_id: null,
      route_id: rawRouteId,
      trip_match_method: "not_requested",
      lat,
      lon,
      bearing: optionalFiniteNumber(position, "bearing"),
      speed: optionalFiniteNumber(position, "speed"),
      vehicle_timestamp: timestamp,
      fetched_at: fetchedAt,
      feed_timestamp: feedTimestamp,
      is_valid_geo: isValidGeo,
      geo_status: geoStatus,
      is_stale: isStale,
      is_eligible: isEligible,
      quality_flags: sortedUnique(flags),
    });
  });

  return {
    schema_version: SCHEMA_VERSION,
    feed_id: feedId,
    fetched_at: fetchedAt,
    feed_timestamp: feedTimestamp,
    vehicles,
    issues,
    stats: {
      decoded_vehicles: decoded,
      emitted_vehicles: vehicles.length,
      invalid_geo: vehicles.filter((vehicle) => !vehicle.is_valid_geo).length,
      stale: vehicles.filter((vehicle) => vehicle.is_stale).length,
      eligible: vehicles.filter((vehicle) => vehicle.is_eligible).length,
      issue_count: issues.length,
    },
  };
}

/** Merge endpoint snapshots (for example Seremban A and B) without losing endpoint IDs. */
export function mergeSnapshots(snapshots: FeedSnapshot[]): FeedSnapshot {
  if (snapshots.length === 0) {
    throw new Error("At least one snapshot is required to merge");
  }
  if (snapshots.length === 1) return snapshots[0];

  const vehicles = snapshots.flatMap((snapshot) => snapshot.vehicles);
  const issues = snapshots.flatMap((snapshot) => snapshot.issues);
  const timestamps = snapshots
    .map((snapshot) => snapshot.feed_timestamp)
    .filter((value): value is number => value !== null);

  const stats: FeedStats = {
    decoded_vehicles: snapshots.reduce((sum, snapshot) => sum + snapshot.stats.decoded_vehicles, 0),
    emitted_vehicles: vehicles.length,
    invalid_geo: vehicles.filter((vehicle) => !vehicle.is_valid_geo).length,
    stale: vehicles.filter((vehicle) => vehicle.is_stale).length,
    eligible: vehicles.filter((vehicle) => vehicle.is_eligible).length,
    issue_count: issues.length,
  };

  return {
    schema_version: SCHEMA_VERSION,
    feed_id: snapshots[0].feed_id,
    fetched_at: Math.max(...snapshots.map((snapshot) => snapshot.fetched_at)),
    feed_timestamp: timestamps.length > 0 ? Math.max(...timestamps) : null,
    vehicles,
    issues,
    stats,
  };
}

export function createEmptySnapshot(feedId: string, fetchedAt: number): FeedSnapshot {
  return {
    schema_version: SCHEMA_VERSION,
    feed_id: feedId,
    fetched_at: fetchedAt,
    feed_timestamp: null,
    vehicles: [],
    issues: [],
    stats: emptyStats(),
  };
}
