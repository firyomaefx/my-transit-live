"""Defensive GTFS-Realtime decoding and deterministic data-quality enrichment."""

from __future__ import annotations

import json
import math
import re
from dataclasses import dataclass
from typing import Any, Iterable

from google.protobuf.message import DecodeError
from google.transit import gtfs_realtime_pb2
from pydantic import BaseModel

from .errors import FeedDecodeError
from .models import SCHEMA_VERSION, FeedIssue, FeedSnapshot, FeedStats, VehicleObservation
from .registry import endpoint_id_from_url

_PREFIX_RE = re.compile(r"^(?:weekday_|weekend_|daily_|\d{8}_)")


@dataclass(frozen=True)
class TripMatch:
    trip_id: str | None
    method: str
    candidates: tuple[str, ...] = ()


def normalize_trip_key(trip_id: str) -> str:
    """Remove documented service-day/date prefixes until a stable tail remains.

    Callers must try exact matching first and reject ambiguous tails.
    """
    value = trip_id
    while True:
        stripped = _PREFIX_RE.sub("", value, count=1)
        if stripped == value or not stripped:
            return value
        value = stripped


def match_trip_id(raw_trip_id: str | None, active_trip_ids: Iterable[str]) -> TripMatch:
    """Match a realtime trip to active static trips: exact, then unique prefix tail."""
    if not raw_trip_id:
        return TripMatch(None, "unmatched")
    active = list(active_trip_ids)
    if raw_trip_id in active:
        return TripMatch(raw_trip_id, "exact", (raw_trip_id,))
    key = normalize_trip_key(raw_trip_id)
    if not key:
        return TripMatch(None, "unmatched")
    candidates = tuple(sorted({t for t in active if normalize_trip_key(t) == key}))
    if len(candidates) == 1:
        return TripMatch(candidates[0], "normalized", candidates)
    if len(candidates) > 1:
        return TripMatch(None, "ambiguous", candidates)
    return TripMatch(None, "unmatched")


def _has(message: Any, field: str) -> bool:
    try:
        return bool(message.HasField(field))
    except (ValueError, AttributeError):
        return bool(getattr(message, field, None))


def _present(message: Any, field: str, default: str | None = None) -> str | None:
    if not _has(message, field):
        return default
    value = getattr(message, field)
    return str(value) if value != "" else default


def _optional_float(message: Any, field: str) -> float | None:
    if not _has(message, field):
        return None
    value = float(getattr(message, field))
    return value if math.isfinite(value) else None


def decode_vehicle_positions(
    payload: bytes,
    *,
    feed_id: str,
    source_url: str,
    fetched_at: int,
    bbox: tuple[float, float, float, float] | None = None,
    stale_after_seconds: int = 120,
    future_skew_seconds: int = 60,
) -> FeedSnapshot:
    """Decode one GTFS-RT vehicle feed. Bad records become issues, not exceptions.

    Protocol-level failure raises FeedDecodeError. Missing timestamps are treated
    conservatively as stale and excluded from eligibility.
    """
    message = gtfs_realtime_pb2.FeedMessage()
    try:
        message.ParseFromString(payload)
    except (DecodeError, ValueError, TypeError) as exc:
        raise FeedDecodeError(feed_id, f"Invalid GTFS-Realtime payload: {exc}") from exc

    endpoint_id = endpoint_id_from_url(source_url)
    feed_timestamp = (
        int(message.header.timestamp)
        if _has(message.header, "timestamp") and int(message.header.timestamp) > 0
        else None
    )
    issues: list[FeedIssue] = []
    vehicles: list[VehicleObservation] = []
    decoded = 0

    for index, entity in enumerate(message.entity):
        if not _has(entity, "vehicle"):
            issues.append(
                FeedIssue(
                    code="non_vehicle_entity",
                    message="Entity has no vehicle payload; skipped.",
                    endpoint_id=endpoint_id,
                    entity_index=index,
                )
            )
            continue
        decoded += 1
        vehicle = entity.vehicle
        if not _has(vehicle, "position"):
            issues.append(
                FeedIssue(
                    code="missing_position",
                    message="Vehicle has no position; skipped.",
                    endpoint_id=endpoint_id,
                    entity_index=index,
                )
            )
            continue
        position = vehicle.position
        if not (_has(position, "latitude") and _has(position, "longitude")):
            issues.append(
                FeedIssue(
                    code="missing_position",
                    message="Position lacks latitude or longitude; skipped.",
                    endpoint_id=endpoint_id,
                    entity_index=index,
                )
            )
            continue
        # Protobuf coordinates are float32; six decimals (~0.1 m) remove binary noise
        # and make Python/JavaScript serialization deterministic.
        lat = round(float(position.latitude), 6)
        lon = round(float(position.longitude), 6)
        if not (math.isfinite(lat) and math.isfinite(lon) and -90 <= lat <= 90 and -180 <= lon <= 180):
            issues.append(
                FeedIssue(
                    code="invalid_coordinates",
                    message=f"Coordinates ({lat}, {lon}) are outside WGS84 bounds; skipped.",
                    endpoint_id=endpoint_id,
                    entity_index=index,
                )
            )
            continue

        timestamp = (
            int(vehicle.timestamp)
            if _has(vehicle, "timestamp") and int(vehicle.timestamp) > 0
            else None
        )
        flags: list[str] = []
        if timestamp is None:
            is_stale = True
            flags.extend(["missing_timestamp", "stale_timestamp"])
        else:
            age = fetched_at - timestamp
            is_stale = age > stale_after_seconds
            if is_stale:
                flags.append("stale_timestamp")
            if age < -future_skew_seconds:
                flags.append("future_timestamp")

        if bbox is None:
            geo_status = "unknown"
            is_valid_geo = False
            flags.append("unknown_service_bbox")
        else:
            min_lon, min_lat, max_lon, max_lat = bbox
            is_valid_geo = min_lon <= lon <= max_lon and min_lat <= lat <= max_lat
            geo_status = "valid" if is_valid_geo else "out_of_bounds"
            if not is_valid_geo:
                flags.append("outside_service_bbox")

        descriptor = vehicle.vehicle if _has(vehicle, "vehicle") else None
        vehicle_id = _present(descriptor, "id") if descriptor is not None else None
        if not vehicle_id:
            flags.append("missing_vehicle_id")
        is_eligible = is_valid_geo and not is_stale and "future_timestamp" not in flags
        trip = vehicle.trip if _has(vehicle, "trip") else None
        raw_trip_id = _present(trip, "trip_id") if trip is not None else None
        raw_route_id = _present(trip, "route_id") if trip is not None else None

        vehicles.append(
            VehicleObservation(
                feed_id=feed_id,
                endpoint_id=endpoint_id,
                source_url=source_url,
                vehicle_id=vehicle_id,
                vehicle_label=_present(descriptor, "label") if descriptor is not None else None,
                raw_trip_id=raw_trip_id,
                raw_route_id=raw_route_id,
                trip_id=None,
                route_id=raw_route_id,
                trip_match_method="not_requested",
                lat=lat,
                lon=lon,
                bearing=_optional_float(position, "bearing"),
                speed=_optional_float(position, "speed"),
                vehicle_timestamp=timestamp,
                fetched_at=fetched_at,
                feed_timestamp=feed_timestamp,
                is_valid_geo=is_valid_geo,
                geo_status=geo_status,  # type: ignore[arg-type]
                is_stale=is_stale,
                is_eligible=is_eligible,
                quality_flags=sorted(set(flags)),
            )
        )

    stats = FeedStats(
        decoded_vehicles=decoded,
        emitted_vehicles=len(vehicles),
        invalid_geo=sum(not v.is_valid_geo for v in vehicles),
        stale=sum(v.is_stale for v in vehicles),
        eligible=sum(v.is_eligible for v in vehicles),
        issue_count=len(issues),
    )
    return FeedSnapshot(
        schema_version=SCHEMA_VERSION,
        feed_id=feed_id,
        fetched_at=fetched_at,
        feed_timestamp=feed_timestamp,
        vehicles=vehicles,
        issues=issues,
        stats=stats,
    )


def merge_snapshots(snapshots: list[FeedSnapshot]) -> FeedSnapshot:
    """Merge endpoint snapshots (for example Seremban A/B) without losing source IDs."""
    if not snapshots:
        raise ValueError("At least one snapshot is required")
    if len(snapshots) == 1:
        return snapshots[0]
    vehicles = [v for snapshot in snapshots for v in snapshot.vehicles]
    issues = [issue for snapshot in snapshots for issue in snapshot.issues]
    timestamps = [s.feed_timestamp for s in snapshots if s.feed_timestamp is not None]
    return FeedSnapshot(
        feed_id=snapshots[0].feed_id,
        fetched_at=max(s.fetched_at for s in snapshots),
        feed_timestamp=max(timestamps) if timestamps else None,
        vehicles=vehicles,
        issues=issues,
        stats=FeedStats(
            decoded_vehicles=sum(s.stats.decoded_vehicles for s in snapshots),
            emitted_vehicles=len(vehicles),
            invalid_geo=sum(not v.is_valid_geo for v in vehicles),
            stale=sum(v.is_stale for v in vehicles),
            eligible=sum(v.is_eligible for v in vehicles),
            issue_count=len(issues),
        ),
    )


def _canonicalize_numbers(value: Any) -> Any:
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("Canonical JSON does not permit non-finite numbers")
        if value == 0:
            return 0
        if value.is_integer():
            return int(value)
        return value
    if isinstance(value, dict):
        return {key: _canonicalize_numbers(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_canonicalize_numbers(item) for item in value]
    return value


def canonical_data(value: BaseModel | dict | list) -> Any:
    if isinstance(value, BaseModel):
        value = value.model_dump(mode="json")
    return _canonicalize_numbers(value)


def canonical_json(value: BaseModel | dict | list) -> str:
    """Stable cross-language JSON: sorted keys, compact separators, normalized numbers."""
    return json.dumps(
        canonical_data(value),
        sort_keys=True,
        ensure_ascii=False,
        separators=(",", ":"),
        allow_nan=False,
    )
