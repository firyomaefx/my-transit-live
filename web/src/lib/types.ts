/**
 * Domain types for the dashboard. These mirror the canonical schema in
 * packages/python/src/my_transit_live/models.py (schema 1.0.0) so that the
 * browser's client-side decoder stays easy to audit against the SDK/pipeline.
 *
 * Nothing here imports the SDK: the web app decodes and enriches feeds on its own.
 */

export const SCHEMA_VERSION = "1.0.0" as const;

export type GeoStatus = "valid" | "out_of_bounds" | "unknown";

export type TripMatchMethod =
  | "not_requested"
  | "exact"
  | "normalized"
  | "unmatched"
  | "ambiguous";

export interface VehicleObservation {
  /** Internal React/list key. Not part of the canonical SDK schema. */
  uid: string;
  feed_id: string;
  endpoint_id: string;
  source_url: string;
  vehicle_id: string | null;
  vehicle_label: string | null;
  raw_trip_id: string | null;
  raw_route_id: string | null;
  trip_id: string | null;
  route_id: string | null;
  trip_match_method: TripMatchMethod;
  lat: number;
  lon: number;
  bearing: number | null;
  speed: number | null;
  vehicle_timestamp: number | null;
  fetched_at: number;
  feed_timestamp: number | null;
  is_valid_geo: boolean;
  geo_status: GeoStatus;
  is_stale: boolean;
  is_eligible: boolean;
  quality_flags: string[];
}

export interface FeedIssue {
  code: "non_vehicle_entity" | "missing_position" | "invalid_coordinates" | (string & {});
  message: string;
  endpoint_id: string | null;
  entity_index: number | null;
}

export interface FeedStats {
  decoded_vehicles: number;
  emitted_vehicles: number;
  invalid_geo: number;
  stale: number;
  eligible: number;
  issue_count: number;
}

export interface FeedSnapshot {
  schema_version: typeof SCHEMA_VERSION;
  feed_id: string;
  fetched_at: number;
  feed_timestamp: number | null;
  vehicles: VehicleObservation[];
  issues: FeedIssue[];
  stats: FeedStats;
}

export interface EnrichmentOptions {
  staleAfterSeconds: number;
  futureSkewSeconds: number;
}
