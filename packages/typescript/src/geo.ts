/** GeoJSON export. Ineligible observations are excluded by default. */

import type { FeedSnapshot, VehicleObservation } from "./models.js";

export type VehicleFeatureProperties = Omit<VehicleObservation, "lat" | "lon">;

export interface PointGeometry {
  type: "Point";
  coordinates: [lon: number, lat: number];
}

export interface VehicleFeature {
  type: "Feature";
  id: string;
  geometry: PointGeometry;
  properties: VehicleFeatureProperties;
}

export interface GeoJSONMetadata {
  schema_version: string;
  feed_id: string;
  fetched_at: number;
  feed_timestamp: number | null;
  eligible_only: boolean;
}

export interface VehicleFeatureCollection {
  type: "FeatureCollection";
  metadata: GeoJSONMetadata;
  features: VehicleFeature[];
}

export interface ToGeoJSONOptions {
  include_ineligible?: boolean;
  includeIneligible?: boolean;
}

/** Convert a snapshot to a typed GeoJSON FeatureCollection. */
export function toGeoJSON(
  snapshot: FeedSnapshot,
  options: ToGeoJSONOptions = {},
): VehicleFeatureCollection {
  const includeIneligible = options.include_ineligible ?? options.includeIneligible ?? false;
  const features: VehicleFeature[] = [];
  for (const vehicle of snapshot.vehicles) {
    if (!includeIneligible && !vehicle.is_eligible) continue;
    const { lat, lon, ...properties } = vehicle;
    features.push({
      type: "Feature",
      id: `${vehicle.endpoint_id}:${vehicle.vehicle_id || vehicle.raw_trip_id || "unknown"}`,
      geometry: { type: "Point", coordinates: [lon, lat] },
      properties,
    });
  }
  return {
    type: "FeatureCollection",
    metadata: {
      schema_version: snapshot.schema_version,
      feed_id: snapshot.feed_id,
      fetched_at: snapshot.fetched_at,
      feed_timestamp: snapshot.feed_timestamp,
      eligible_only: !includeIneligible,
    },
    features,
  };
}

export const to_geojson = toGeoJSON;
