"""GeoJSON export. Ineligible observations are excluded by default."""

from __future__ import annotations

from .models import FeedSnapshot


def to_geojson(snapshot: FeedSnapshot, *, include_ineligible: bool = False) -> dict:
    features = []
    for vehicle in snapshot.vehicles:
        if not include_ineligible and not vehicle.is_eligible:
            continue
        properties = vehicle.model_dump(mode="json")
        lon = properties.pop("lon")
        lat = properties.pop("lat")
        features.append(
            {
                "type": "Feature",
                "id": f"{vehicle.endpoint_id}:{vehicle.vehicle_id or vehicle.raw_trip_id or 'unknown'}",
                "geometry": {"type": "Point", "coordinates": [lon, lat]},
                "properties": properties,
            }
        )
    return {
        "type": "FeatureCollection",
        "metadata": {
            "schema_version": snapshot.schema_version,
            "feed_id": snapshot.feed_id,
            "fetched_at": snapshot.fetched_at,
            "feed_timestamp": snapshot.feed_timestamp,
            "eligible_only": not include_ineligible,
        },
        "features": features,
    }
