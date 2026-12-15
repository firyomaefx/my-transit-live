/** Versioned, canonical domain models shared across SDKs and the pipeline. */

import { z } from "zod";

export const SCHEMA_VERSION = "1.0.0" as const;

export const GeoStatusSchema = z.enum(["valid", "out_of_bounds", "unknown"]);
export type GeoStatus = z.infer<typeof GeoStatusSchema>;

export const TripMatchMethodSchema = z.enum([
  "not_requested",
  "exact",
  "normalized",
  "unmatched",
  "ambiguous",
]);
export type TripMatchMethod = z.infer<typeof TripMatchMethodSchema>;

/** One decoded, geo-enriched vehicle observation. */
export const VehicleObservationSchema = z.strictObject({
  feed_id: z.string(),
  endpoint_id: z.string(),
  source_url: z.string(),
  vehicle_id: z.string().nullable().default(null),
  vehicle_label: z.string().nullable().default(null),
  raw_trip_id: z.string().nullable().default(null),
  raw_route_id: z.string().nullable().default(null),
  trip_id: z.string().nullable().default(null),
  route_id: z.string().nullable().default(null),
  trip_match_method: TripMatchMethodSchema.default("not_requested"),
  lat: z.number().finite(),
  lon: z.number().finite(),
  bearing: z.number().finite().nullable().default(null),
  speed: z.number().finite().nullable().default(null),
  vehicle_timestamp: z.number().int().nullable().default(null),
  fetched_at: z.number().int(),
  feed_timestamp: z.number().int().nullable().default(null),
  is_valid_geo: z.boolean(),
  geo_status: GeoStatusSchema,
  is_stale: z.boolean(),
  is_eligible: z.boolean(),
  quality_flags: z.array(z.string()).default([]),
});
export type VehicleObservation = z.infer<typeof VehicleObservationSchema>;

/** A recoverable per-entity decoding problem. */
export const FeedIssueSchema = z.strictObject({
  code: z.string(),
  message: z.string(),
  endpoint_id: z.string().nullable().default(null),
  entity_index: z.number().int().nullable().default(null),
});
export type FeedIssue = z.infer<typeof FeedIssueSchema>;

/** Deterministic aggregate counts for one logical feed. */
export const FeedStatsSchema = z.strictObject({
  decoded_vehicles: z.number().int(),
  emitted_vehicles: z.number().int(),
  invalid_geo: z.number().int(),
  stale: z.number().int(),
  eligible: z.number().int(),
  issue_count: z.number().int(),
});
export type FeedStats = z.infer<typeof FeedStatsSchema>;

/** Canonical snapshot for one logical feed (possibly merged endpoints). */
export const FeedSnapshotSchema = z.strictObject({
  schema_version: z.string().default(SCHEMA_VERSION),
  feed_id: z.string(),
  fetched_at: z.number().int(),
  feed_timestamp: z.number().int().nullable().default(null),
  vehicles: z.array(VehicleObservationSchema).default([]),
  issues: z.array(FeedIssueSchema).default([]),
  stats: FeedStatsSchema,
});
export type FeedSnapshot = z.infer<typeof FeedSnapshotSchema>;

// Class-like aliases mirroring the Python models for callers that prefer
// `VehicleObservation.parse(...)` over importing the *Schema constant.
export const VehicleObservation = VehicleObservationSchema;
export const FeedIssue = FeedIssueSchema;
export const FeedStats = FeedStatsSchema;
export const FeedSnapshot = FeedSnapshotSchema;
