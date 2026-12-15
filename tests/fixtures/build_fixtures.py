"""Regenerate small deterministic GTFS-Realtime fixtures (no network access)."""

from __future__ import annotations

from pathlib import Path

from google.transit import gtfs_realtime_pb2

ROOT = Path(__file__).resolve().parent
STALE_TIMESTAMP = 1_699_999_800
FUTURE_TIMESTAMP = 1_700_000_250


def _vehicle(
    feed: gtfs_realtime_pb2.FeedMessage,
    entity_id: str,
    vehicle_id: str | None = "bus-1",
    label: str | None = "Rapid 1",
) -> gtfs_realtime_pb2.VehiclePosition:
    entity = feed.entity.add(id=entity_id)
    vehicle = entity.vehicle
    if vehicle_id is not None:
        vehicle.vehicle.id = vehicle_id
    if label is not None:
        vehicle.vehicle.label = label
    return vehicle


def build_rapid_kl() -> bytes:
    feed = gtfs_realtime_pb2.FeedMessage()
    feed.header.gtfs_realtime_version = "2.0"
    feed.header.timestamp = 1_700_000_000
    feed.header.incrementality = gtfs_realtime_pb2.FeedHeader.FULL_DATASET

    fresh = _vehicle(feed, "e1")
    fresh.trip.trip_id = "30000001_1000000855_053000_02"
    fresh.trip.route_id = "R1"
    fresh.position.latitude = 3.139
    fresh.position.longitude = 101.6869
    fresh.position.bearing = 90.0
    fresh.position.speed = 5.5
    fresh.timestamp = 1_700_000_000

    stale = _vehicle(feed, "e2", "bus-old", "")
    stale.trip.trip_id = "30000001_OLD"
    stale.position.latitude = 3.14
    stale.position.longitude = 101.69
    stale.timestamp = STALE_TIMESTAMP

    drift = _vehicle(feed, "e3", "bus-drift")
    drift.trip.route_id = "R2"
    drift.position.latitude = 1.111
    drift.position.longitude = 103.999
    drift.timestamp = 1_700_000_000

    missing_time = _vehicle(feed, "e4", "bus-nots")
    missing_time.position.latitude = 3.15
    missing_time.position.longitude = 101.70

    future = _vehicle(feed, "e5", "bus-future")
    future.position.latitude = 3.16
    future.position.longitude = 101.70
    future.timestamp = FUTURE_TIMESTAMP

    feed.entity.add(id="alert-1")

    no_position = _vehicle(feed, "e7", "bus-no-position")
    no_position.trip.trip_id = "NO_POSITION"

    invalid = _vehicle(feed, "e8", "bus-invalid")
    invalid.position.latitude = 95.0
    invalid.position.longitude = 101.70
    invalid.timestamp = 1_700_000_000

    anonymous = _vehicle(feed, "e9", None, None)
    anonymous.position.latitude = 3.17
    anonymous.position.longitude = 101.70
    anonymous.timestamp = 1_700_000_000
    return feed.SerializeToString()


def main() -> None:
    (ROOT / "rapid-bus-kl.vehicle.pb").write_bytes(build_rapid_kl())

    rail = gtfs_realtime_pb2.FeedMessage()
    rail.header.gtfs_realtime_version = "2.0"
    rail.header.timestamp = 1_700_000_000
    entity = rail.entity.add(id="rail-1")
    entity.vehicle.vehicle.id = "EMU-12"
    entity.vehicle.trip.trip_id = "KTMB-100"
    entity.vehicle.trip.route_id = "SEREMBAN-LINE"
    entity.vehicle.position.latitude = 3.0
    entity.vehicle.position.longitude = 101.7
    entity.vehicle.timestamp = 1_700_000_000
    (ROOT / "ktmb.vehicle.pb").write_bytes(rail.SerializeToString())
    print("fixtures written")


if __name__ == "__main__":
    main()
