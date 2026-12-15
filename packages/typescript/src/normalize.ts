/** Defensive GTFS-Realtime decoding and deterministic data-quality enrichment. */

import GtfsRealtimeBindings from "gtfs-realtime-bindings";

import { ConfigurationError, FeedDecodeError } from "./errors.js";
import {
  FeedSnapshotSchema,
  SCHEMA_VERSION,
  type FeedIssue,
  type FeedSnapshot,
  type FeedStats,
  type GeoStatus,
  type TripMatchMethod,
  type VehicleObservation,
} from "./models.js";
import { endpointIdFromUrl } from "./registry.js";

const { FeedMessage } = GtfsRealtimeBindings.transit_realtime;

type RawRecord = Record<string, unknown>;

export interface TripMatch {
  readonly trip_id: string | null;
  readonly method: TripMatchMethod;
  readonly candidates: readonly string[];
}

export type BBoxLike = readonly [number, number, number, number] | readonly number[];

export interface DecodeOptionsCommon {
  bbox?: BBoxLike | null;
  stale_after_seconds?: number;
  future_skew_seconds?: number;
  staleAfterSeconds?: number;
  futureSkewSeconds?: number;
}

export type DecodeVehiclePositionsOptions = DecodeOptionsCommon &
  (
    | {
        feed_id: string;
        source_url: string;
        fetched_at: number;
      }
    | {
        feedId: string;
        sourceUrl: string;
        fetchedAt: number;
      }
  );

const PREFIX_RE = /^(?:weekday_|weekend_|daily_|\d{8}_)/;

/**
 * Remove documented service-day/date prefixes until a stable tail remains.
 * Callers must try exact matching first and reject ambiguous tails.
 */
export function normalizeTripKey(tripId: string): string {
  let value = tripId;
  for (;;) {
    const stripped = value.replace(PREFIX_RE, "");
    if (stripped === value || stripped.length === 0) return value;
    value = stripped;
  }
}

export const normalize_trip_key = normalizeTripKey;

/** Compare strings by Unicode code point, matching Python's sorted(). */
function compareStrings(left: string, right: string): number {
  const a = Array.from(left);
  const b = Array.from(right);
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const ac = (a[index] as string).codePointAt(0) as number;
    const bc = (b[index] as string).codePointAt(0) as number;
    if (ac !== bc) return ac - bc;
  }
  return a.length - b.length;
}

/** Match a realtime trip to active static trips: exact, then unique prefix tail. */
export function matchTripId(
  rawTripId: string | null | undefined,
  activeTripIds: Iterable<string>,
): TripMatch {
  if (!rawTripId) {
    return { trip_id: null, method: "unmatched", candidates: [] };
  }
  const active = Array.from(activeTripIds);
  if (active.includes(rawTripId)) {
    return { trip_id: rawTripId, method: "exact", candidates: [rawTripId] };
  }
  const key = normalizeTripKey(rawTripId);
  if (!key) {
    return { trip_id: null, method: "unmatched", candidates: [] };
  }
  const candidateSet = new Set<string>();
  for (const tripId of active) {
    if (normalizeTripKey(tripId) === key) candidateSet.add(tripId);
  }
  const candidates = Array.from(candidateSet).sort(compareStrings);
  if (candidates.length === 1) {
    return { trip_id: candidates[0] as string, method: "normalized", candidates };
  }
  if (candidates.length > 1) {
    return { trip_id: null, method: "ambiguous", candidates };
  }
  return { trip_id: null, method: "unmatched", candidates: [] };
}

export const match_trip_id = matchTripId;

function asRecord(value: unknown): RawRecord | null {
  if (typeof value === "object" && value !== null) return value as RawRecord;
  return null;
}

/** True only when a proto2 field was present on the wire (protobufjs own property). */
function hasField(message: RawRecord | null, field: string): boolean {
  if (message === null) return false;
  if (!Object.prototype.hasOwnProperty.call(message, field)) return false;
  const value = message[field];
  return value !== undefined && value !== null;
}

function presentString(message: RawRecord | null, field: string): string | null {
  if (message === null) return null;
  const value = message[field];
  if (typeof value !== "string" || value.length === 0) return null;
  return value;
}

function optionalFloat(message: RawRecord | null, field: string): number | null {
  if (!hasField(message, field)) return null;
  const value = Number((message as RawRecord)[field]);
  return Number.isFinite(value) ? value : null;
}

/** Convert a protobufjs int64 (number, Long, bigint) to a safe integer number. */
function integerValue(value: unknown): number {
  if (typeof value === "number") return Math.trunc(value);
  if (typeof value === "bigint") return Number(value);
  if (value !== null && typeof value === "object") {
    const longLike = value as { toNumber?: () => number; toString?: () => string };
    if (typeof longLike.toNumber === "function") return Math.trunc(longLike.toNumber());
    if (typeof longLike.toString === "function") return Math.trunc(Number(longLike.toString()));
  }
  return Math.trunc(Number(value));
}

/**
 * Protobuf coordinates are float32; six decimals (~0.1 m) remove binary noise
 * and make Python/JavaScript serialization deterministic. This performs exact
 * round-half-to-even on the binary double value, matching Python's round(x, 6)
 * even for exact decimal ties (where toFixed would round away from zero).
 */
const F64_VIEW = new Float64Array(1);
const U64_VIEW = new BigUint64Array(F64_VIEW.buffer);
const FRACTION_MASK = (1n << 52n) - 1n;
const TEN_TO_SIX_ODD = 15625n; // 10^6 = 2^6 * 5^6; factor 2^6 enters the exponent.

function roundCoordinate(value: number): number {
  if (!Number.isFinite(value)) return value;
  if (value === 0) return value;
  // Above this magnitude a double has no meaningful six-decimal tail and the
  // scaled integer could exceed Number.MAX_SAFE_INTEGER.
  if (Math.abs(value) >= 1e9) return value;
  F64_VIEW[0] = value;
  const bits = U64_VIEW[0] as bigint;
  const negative = (bits >> 63n) === 1n;
  const exponentBits = Number((bits >> 52n) & 0x7ffn);
  const fraction = bits & FRACTION_MASK;
  let mantissa: bigint;
  let exponent2: number;
  if (exponentBits === 0) {
    mantissa = fraction;
    exponent2 = -1074;
  } else {
    mantissa = (1n << 52n) | fraction;
    exponent2 = exponentBits - 1075;
  }
  // |value| * 10^6 = mantissa * 5^6 * 2^(exponent2 + 6)
  const numerator = mantissa * TEN_TO_SIX_ODD;
  const shift = exponent2 + 6;
  let scaled: bigint;
  if (shift >= 0) {
    scaled = numerator << BigInt(shift);
  } else {
    const denominator = 1n << BigInt(-shift);
    const quotient = numerator / denominator;
    const remainder = numerator % denominator;
    const twiceRemainder = remainder * 2n;
    if (twiceRemainder > denominator) {
      scaled = quotient + 1n;
    } else if (twiceRemainder < denominator) {
      scaled = quotient;
    } else {
      // Exact tie: keep the even last digit.
      scaled = (quotient & 1n) === 1n ? quotient + 1n : quotient;
    }
  }
  const magnitude = Number(scaled) / 1_000_000;
  if (magnitude === 0) return negative ? -0 : 0;
  return negative ? -magnitude : magnitude;
}

/** Format a float like Python's repr(float), used in invalid-coordinate messages. */
function pythonFloat(value: number): string {
  if (Number.isNaN(value)) return "nan";
  if (value === Number.POSITIVE_INFINITY) return "inf";
  if (value === Number.NEGATIVE_INFINITY) return "-inf";
  if (Object.is(value, -0)) return "-0.0";
  if (Number.isInteger(value)) return `${value}.0`;
  return String(value);
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function isSnakeOptions(
  options: DecodeVehiclePositionsOptions | Record<string, unknown>,
): options is DecodeOptionsCommon & { feed_id: string; source_url: string; fetched_at: number } {
  return typeof (options as Record<string, unknown>).feed_id === "string";
}

/**
 * Decode one GTFS-RT vehicle feed. Bad records become issues, not exceptions.
 * Protocol-level failure raises FeedDecodeError. Missing timestamps are treated
 * conservatively as stale and excluded from eligibility.
 */
export function decodeVehiclePositions(
  payload: Uint8Array,
  options: DecodeVehiclePositionsOptions,
): FeedSnapshot {
  const candidate = options as unknown as Record<string, unknown>;
  const feedId = isSnakeOptions(candidate) ? candidate.feed_id : (candidate.feedId as string);
  const sourceUrl = isSnakeOptions(candidate)
    ? candidate.source_url
    : (candidate.sourceUrl as string);
  const fetchedAt = isSnakeOptions(candidate)
    ? candidate.fetched_at
    : (candidate.fetchedAt as number);
  if (typeof feedId !== "string" || typeof sourceUrl !== "string" || typeof fetchedAt !== "number") {
    throw new ConfigurationError(
      "decodeVehiclePositions requires feed_id/source_url/fetched_at (or feedId/sourceUrl/fetchedAt)",
    );
  }
  const staleAfterSeconds =
    (candidate.stale_after_seconds as number | undefined) ??
    (candidate.staleAfterSeconds as number | undefined) ??
    120;
  const futureSkewSeconds =
    (candidate.future_skew_seconds as number | undefined) ??
    (candidate.futureSkewSeconds as number | undefined) ??
    60;
  const rawBBox = candidate.bbox;
  const bbox =
    rawBBox === undefined || rawBBox === null
      ? null
      : Array.from(rawBBox as Iterable<number>);
  if (bbox !== null && (bbox.length !== 4 || bbox.some((value) => !Number.isFinite(value)))) {
    throw new ConfigurationError("bbox must contain four finite numbers");
  }

  let message: unknown;
  try {
    message = FeedMessage.decode(payload);
  } catch (error) {
    throw new FeedDecodeError(
      feedId,
      `Invalid GTFS-Realtime payload: ${errorMessage(error)}`,
      { cause: error },
    );
  }
  const root = asRecord(message) ?? {};
  const endpointId = endpointIdFromUrl(sourceUrl);
  const header = asRecord(root.header);
  const rawFeedTimestamp =
    header !== null && hasField(header, "timestamp") ? integerValue(header.timestamp) : 0;
  const feedTimestamp = rawFeedTimestamp > 0 ? rawFeedTimestamp : null;

  const issues: FeedIssue[] = [];
  const vehicles: VehicleObservation[] = [];
  let decoded = 0;

  const entities = Array.isArray(root.entity) ? (root.entity as unknown[]) : [];
  for (let index = 0; index < entities.length; index += 1) {
    const entity = asRecord(entities[index]);
    if (entity === null || !hasField(entity, "vehicle")) {
      issues.push({
        code: "non_vehicle_entity",
        message: "Entity has no vehicle payload; skipped.",
        endpoint_id: endpointId,
        entity_index: index,
      });
      continue;
    }
    decoded += 1;
    const vehicle = asRecord(entity.vehicle);
    if (vehicle === null || !hasField(vehicle, "position")) {
      issues.push({
        code: "missing_position",
        message: "Vehicle has no position; skipped.",
        endpoint_id: endpointId,
        entity_index: index,
      });
      continue;
    }
    const position = asRecord(vehicle.position);
    if (
      position === null ||
      !hasField(position, "latitude") ||
      !hasField(position, "longitude")
    ) {
      issues.push({
        code: "missing_position",
        message: "Position lacks latitude or longitude; skipped.",
        endpoint_id: endpointId,
        entity_index: index,
      });
      continue;
    }
    const lat = roundCoordinate(Number(position.latitude));
    const lon = roundCoordinate(Number(position.longitude));
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      lat < -90 ||
      lat > 90 ||
      lon < -180 ||
      lon > 180
    ) {
      issues.push({
        code: "invalid_coordinates",
        message: `Coordinates (${pythonFloat(lat)}, ${pythonFloat(lon)}) are outside WGS84 bounds; skipped.`,
        endpoint_id: endpointId,
        entity_index: index,
      });
      continue;
    }

    const rawTimestamp =
      hasField(vehicle, "timestamp") ? integerValue(vehicle.timestamp) : 0;
    const timestamp = rawTimestamp > 0 ? rawTimestamp : null;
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

    let geoStatus: GeoStatus;
    let isValidGeo: boolean;
    if (bbox === null) {
      geoStatus = "unknown";
      isValidGeo = false;
      flags.push("unknown_service_bbox");
    } else {
      const [minLon, minLat, maxLon, maxLat] = bbox as [number, number, number, number];
      isValidGeo = minLon <= lon && lon <= maxLon && minLat <= lat && lat <= maxLat;
      geoStatus = isValidGeo ? "valid" : "out_of_bounds";
      if (!isValidGeo) flags.push("outside_service_bbox");
    }

    const descriptor = hasField(vehicle, "vehicle") ? asRecord(vehicle.vehicle) : null;
    const vehicleId = presentString(descriptor, "id");
    if (!vehicleId) flags.push("missing_vehicle_id");
    const vehicleLabel = presentString(descriptor, "label");
    const isEligible =
      isValidGeo && !isStale && !flags.includes("future_timestamp");

    const trip = hasField(vehicle, "trip") ? asRecord(vehicle.trip) : null;
    const rawTripId = presentString(trip, "tripId");
    const rawRouteId = presentString(trip, "routeId");

    vehicles.push({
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
      bearing: optionalFloat(position, "bearing"),
      speed: optionalFloat(position, "speed"),
      vehicle_timestamp: timestamp,
      fetched_at: fetchedAt,
      feed_timestamp: feedTimestamp,
      is_valid_geo: isValidGeo,
      geo_status: geoStatus,
      is_stale: isStale,
      is_eligible: isEligible,
      quality_flags: Array.from(new Set(flags)).sort(),
    });
  }

  const stats: FeedStats = {
    decoded_vehicles: decoded,
    emitted_vehicles: vehicles.length,
    invalid_geo: vehicles.filter((vehicle) => !vehicle.is_valid_geo).length,
    stale: vehicles.filter((vehicle) => vehicle.is_stale).length,
    eligible: vehicles.filter((vehicle) => vehicle.is_eligible).length,
    issue_count: issues.length,
  };
  return FeedSnapshotSchema.parse({
    schema_version: SCHEMA_VERSION,
    feed_id: feedId,
    fetched_at: fetchedAt,
    feed_timestamp: feedTimestamp,
    vehicles,
    issues,
    stats,
  });
}

export const decode_vehicle_positions = decodeVehiclePositions;

/**
 * Merge endpoint snapshots (for example Seremban A/B) without losing source IDs.
 * A single snapshot is returned by identity, matching the Python SDK.
 */
export function mergeSnapshots(snapshots: readonly FeedSnapshot[]): FeedSnapshot {
  if (snapshots.length === 0) {
    throw new Error("At least one snapshot is required");
  }
  if (snapshots.length === 1) return snapshots[0] as FeedSnapshot;
  const vehicles = snapshots.flatMap((snapshot) => snapshot.vehicles);
  const issues = snapshots.flatMap((snapshot) => snapshot.issues);
  const timestamps = snapshots
    .map((snapshot) => snapshot.feed_timestamp)
    .filter((value): value is number => value !== null);
  const feedTimestamp = timestamps.length > 0 ? Math.max(...timestamps) : null;
  return FeedSnapshotSchema.parse({
    schema_version: SCHEMA_VERSION,
    feed_id: (snapshots[0] as FeedSnapshot).feed_id,
    fetched_at: Math.max(...snapshots.map((snapshot) => snapshot.fetched_at)),
    feed_timestamp: feedTimestamp,
    vehicles,
    issues,
    stats: {
      decoded_vehicles: snapshots.reduce(
        (total, snapshot) => total + snapshot.stats.decoded_vehicles,
        0,
      ),
      emitted_vehicles: vehicles.length,
      invalid_geo: vehicles.filter((vehicle) => !vehicle.is_valid_geo).length,
      stale: vehicles.filter((vehicle) => vehicle.is_stale).length,
      eligible: vehicles.filter((vehicle) => vehicle.is_eligible).length,
      issue_count: issues.length,
    },
  });
}

export const merge_snapshots = mergeSnapshots;

export { canonicalJson, canonical_json } from "./canonical.js";
