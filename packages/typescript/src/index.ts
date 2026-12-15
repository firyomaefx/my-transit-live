/** my-transit-live: typed, defensive access to Malaysia's GTFS feeds. */

export {
  ConfigurationError,
  FeedDecodeError,
  FeedFetchError,
  FeedNotFoundError,
  MyTransitError,
  StaticFeedUnavailableError,
} from "./errors.js";
export {
  canonicalJson,
  canonical_json,
  canonicalizeNumbers,
} from "./canonical.js";
export {
  FeedIssue,
  FeedIssueSchema,
  FeedSnapshot,
  FeedSnapshotSchema,
  FeedStats,
  FeedStatsSchema,
  GeoStatusSchema,
  SCHEMA_VERSION,
  TripMatchMethodSchema,
  VehicleObservation,
  VehicleObservationSchema,
} from "./models.js";
export type {
  FeedIssue as FeedIssueData,
  FeedSnapshot as FeedSnapshotData,
  FeedStats as FeedStatsData,
  GeoStatus,
  TripMatchMethod,
  VehicleObservation as VehicleObservationData,
} from "./models.js";
export {
  defaultRegistryPath,
  endpointIdFromUrl,
  endpoint_id_from_url,
  loadRegistry,
  load_registry,
  parseRegistry,
  parse_registry,
  registryPathCandidates,
} from "./registry.js";
export type {
  ApiSettings,
  BBoxTuple,
  EndpointPair,
  Registry,
  RegistryDict,
  Service,
  ServiceDict,
} from "./registry.js";
export {
  decodeVehiclePositions,
  decode_vehicle_positions,
  matchTripId,
  match_trip_id,
  mergeSnapshots,
  merge_snapshots,
  normalizeTripKey,
  normalize_trip_key,
} from "./normalize.js";
export type {
  BBoxLike,
  DecodeOptionsCommon,
  DecodeVehiclePositionsOptions,
  TripMatch,
} from "./normalize.js";
export { toGeoJSON, to_geojson } from "./geo.js";
export type {
  GeoJSONMetadata,
  PointGeometry,
  ToGeoJSONOptions,
  VehicleFeature,
  VehicleFeatureCollection,
  VehicleFeatureProperties,
} from "./geo.js";
export { AsyncRateLimiter } from "./rate_limit.js";
export type {
  AsyncRateLimiterOptions,
  RateLimiter,
  SleepFunction,
} from "./rate_limit.js";
export { AsyncTransitClient, TransitClient } from "./client.js";
export type {
  FetchLike,
  GetVehiclePositionsOptions,
  TransitClientOptions,
} from "./client.js";

export const VERSION = "0.1.0";
export const __version__ = VERSION;
