"""Versioned, canonical domain models shared across SDKs and the pipeline."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

SCHEMA_VERSION = "1.0.0"

GeoStatus = Literal["valid", "out_of_bounds", "unknown"]
TripMatchMethod = Literal["not_requested", "exact", "normalized", "unmatched", "ambiguous"]


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class VehicleObservation(_Model):
    feed_id: str
    endpoint_id: str
    source_url: str
    vehicle_id: str | None = None
    vehicle_label: str | None = None
    raw_trip_id: str | None = None
    raw_route_id: str | None = None
    trip_id: str | None = None
    route_id: str | None = None
    trip_match_method: TripMatchMethod = "not_requested"
    lat: float
    lon: float
    bearing: float | None = None
    speed: float | None = None
    vehicle_timestamp: int | None = None
    fetched_at: int
    feed_timestamp: int | None = None
    is_valid_geo: bool
    geo_status: GeoStatus
    is_stale: bool
    is_eligible: bool
    quality_flags: list[str] = Field(default_factory=list)


class FeedIssue(_Model):
    code: str
    message: str
    endpoint_id: str | None = None
    entity_index: int | None = None


class FeedStats(_Model):
    decoded_vehicles: int
    emitted_vehicles: int
    invalid_geo: int
    stale: int
    eligible: int
    issue_count: int


class FeedSnapshot(_Model):
    schema_version: str = SCHEMA_VERSION
    feed_id: str
    fetched_at: int
    feed_timestamp: int | None = None
    vehicles: list[VehicleObservation] = Field(default_factory=list)
    issues: list[FeedIssue] = Field(default_factory=list)
    stats: FeedStats
