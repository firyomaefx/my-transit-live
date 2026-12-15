"""Coverage-aware stop arrival interpolation and reliability metrics.

The estimator is intentionally conservative. It interpolates only when two
increasing positions bracket a stop, rejects ambiguous/backward projections,
and suppresses metrics when collector coverage is inadequate.
"""

from __future__ import annotations

import csv
import io
import json
import math
import statistics
import zipfile
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from pathlib import Path
from typing import Any

import pyarrow as pa
import pyarrow.parquet as pq
from pyproj import Transformer
from shapely.geometry import LineString, Point

from my_transit_live.gtfs import GTFSIndex, parse_gtfs_zip
from my_transit_live.models import FeedSnapshot
from my_transit_live.registry import ApiSettings, Registry

from pipeline.common import MYT, atomic_write_json, operating_window_seconds


@dataclass(frozen=True)
class StopTime:
    trip_id: str
    stop_id: str
    stop_sequence: int
    arrival_seconds: int
    departure_seconds: int


@dataclass
class ScheduleBundle:
    feed_id: str
    index: GTFSIndex
    stops: dict[str, tuple[float, float]]
    stop_times: dict[str, list[StopTime]]
    shapes: dict[str, list[tuple[float, float]]]
    directions: dict[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class Arrival:
    feed_id: str
    trip_id: str
    route_id: str
    direction_id: str
    stop_id: str
    stop_sequence: int
    scheduled_seconds: int
    scheduled_epoch: float
    observed_epoch: float
    delay_seconds: float
    interpolated: bool = True


def gtfs_seconds(value: str) -> int:
    hours, minutes, seconds = (int(part) for part in value.strip().split(":"))
    return hours * 3600 + minutes * 60 + seconds


def _csv_rows(archive: zipfile.ZipFile, name: str) -> list[dict[str, str]]:
    try:
        text = archive.read(name).decode("utf-8-sig", errors="replace")
    except KeyError:
        return []
    return list(csv.DictReader(io.StringIO(text)))


def parse_bundle(feed_id: str, payload: bytes) -> ScheduleBundle:
    index = parse_gtfs_zip(payload)
    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        stops = {
            row["stop_id"].strip(): (float(row["stop_lat"]), float(row["stop_lon"]))
            for row in _csv_rows(archive, "stops.txt")
            if row.get("stop_id") and row.get("stop_lat") and row.get("stop_lon")
        }
        stop_times: dict[str, list[StopTime]] = {}
        for row in _csv_rows(archive, "stop_times.txt"):
            trip_id = (row.get("trip_id") or "").strip()
            arrival = (row.get("arrival_time") or row.get("departure_time") or "").strip()
            if not trip_id or not arrival or not row.get("stop_id"):
                continue
            try:
                arrival_seconds = gtfs_seconds(arrival)
                departure = (row.get("departure_time") or arrival).strip()
                departure_seconds = gtfs_seconds(departure)
                sequence = int(row["stop_sequence"])
            except (ValueError, KeyError):
                continue
            stop_times.setdefault(trip_id, []).append(
                StopTime(trip_id, row["stop_id"].strip(), sequence, arrival_seconds, departure_seconds)
            )
        for entries in stop_times.values():
            entries.sort(key=lambda item: item.stop_sequence)
        shapes: dict[str, list[tuple[float, float]]] = {}
        for row in _csv_rows(archive, "shapes.txt"):
            shape_id = (row.get("shape_id") or "").strip()
            try:
                point = (float(row["shape_pt_lat"]), float(row["shape_pt_lon"]))
                sequence = int(row["shape_pt_sequence"])
            except (ValueError, KeyError):
                continue
            if shape_id:
                shapes.setdefault(shape_id, []).append((sequence, point[0], point[1]))  # type: ignore[arg-type]
        clean_shapes = {
            shape_id: [(float(item[2]), float(item[1])) for item in sorted(points)]  # type: ignore[index]
            for shape_id, points in shapes.items()
        }
        directions = {
            row["trip_id"].strip(): (row.get("direction_id") or "").strip()
            for row in _csv_rows(archive, "trips.txt")
            if row.get("trip_id")
        }
    return ScheduleBundle(feed_id, index, stops, stop_times, clean_shapes, directions)


def merge_bundles(bundles: list[ScheduleBundle]) -> ScheduleBundle:
    if len(bundles) == 1:
        return bundles[0]
    first = bundles[0]
    return ScheduleBundle(
        feed_id=first.feed_id,
        index=GTFSIndex(
            trips={k: v for b in bundles for k, v in b.index.trips.items()},
            routes={k: v for b in bundles for k, v in b.index.routes.items()},
            calendar=tuple(row for b in bundles for row in b.index.calendar),
            calendar_dates=tuple(row for b in bundles for row in b.index.calendar_dates),
            trips_with_stops=frozenset().union(*(b.index.trips_with_stops for b in bundles)),
        ),
        stops={k: v for b in bundles for k, v in b.stops.items()},
        stop_times={k: v for b in bundles for k, v in b.stop_times.items()},
        shapes={k: v for b in bundles for k, v in b.shapes.items()},
        directions={k: v for b in bundles for k, v in b.directions.items()},
    )


def _projector(points: list[tuple[float, float]]) -> tuple[Transformer, Transformer]:
    mean_lon = sum(p[0] for p in points) / len(points)
    zone = max(1, min(60, int((mean_lon + 180.0) // 6.0) + 1))
    epsg = 32600 + zone
    return (
        Transformer.from_crs(4326, epsg, always_xy=True),
        Transformer.from_crs(epsg, 4326, always_xy=True),
    )


def excess_wait_time(headways_minutes: list[float], scheduled_headway_minutes: float) -> float:
    """EWT = sum(h^2)/(2*sum(h)) - H_sched/2, in minutes."""
    if not headways_minutes or scheduled_headway_minutes <= 0:
        raise ValueError("headways and a positive scheduled headway are required")
    if any(h <= 0 for h in headways_minutes):
        raise ValueError("headways must be positive")
    return sum(h * h for h in headways_minutes) / (2 * sum(headways_minutes)) - scheduled_headway_minutes / 2


def _median(values: list[float]) -> float | None:
    return statistics.median(values) if values else None


def _safe_pct(numerator: int | float, denominator: int | float) -> float | None:
    return round(numerator / denominator * 100.0, 3) if denominator else None


def _service_date_matches(fetched_at: int, service_date: date) -> bool:
    return datetime.fromtimestamp(fetched_at, tz=MYT).date() == service_date


def _scheduled_epoch(day: date, seconds: int) -> float:
    start = datetime.combine(day, time.min, tzinfo=MYT)
    return (start + timedelta(seconds=seconds)).timestamp()


def _prepare_line(bundle: ScheduleBundle, trip_id: str) -> LineString | None:
    row = bundle.index.trips.get(trip_id)
    if row is None:
        return None
    shape_id = (row.get("shape_id") or "").strip()
    shape = bundle.shapes.get(shape_id) if shape_id else None
    coordinates = shape
    if not coordinates:
        stop_ids = [entry.stop_id for entry in bundle.stop_times.get(trip_id, [])]
        coordinates = [bundle.stops[sid] for sid in stop_ids if sid in bundle.stops]
    if not coordinates or len(coordinates) < 2:
        return None
    forward, _ = _projector(coordinates)
    projected = [forward.transform(lon, lat) for lon, lat in coordinates]
    # Remove consecutive duplicates, which make shapely lines invalid.
    deduped = [projected[0]]
    for point in projected[1:]:
        if abs(point[0] - deduped[-1][0]) + abs(point[1] - deduped[-1][1]) > 1e-9:
            deduped.append(point)
    if len(deduped) < 2:
        return None
    return LineString(deduped)


def extract_arrivals(
    observations: list[dict[str, Any]],
    bundle: ScheduleBundle,
    service_date: date,
    *,
    max_snap_distance_meters: float = 100.0,
) -> tuple[list[Arrival], dict[str, int]]:
    """Interpolate stop crossings for eligible trajectory observations."""
    diagnostics = {
        "eligible_observations": 0,
        "unmatched_observations": 0,
        "trips_without_stop_times": 0,
        "trips_without_geometry": 0,
        "loop_or_backward_stops_skipped": 0,
        "stops_outside_observed_progress": 0,
    }
    active_ids = bundle.index.active_trip_ids(service_date)
    groups: dict[tuple[str, str, str], list[dict[str, Any]]] = {}
    for row in observations:
        if not row.get("is_eligible"):
            continue
        if not _service_date_matches(int(row["fetched_at"]), service_date):
            continue
        diagnostics["eligible_observations"] += 1
        raw_trip = row.get("raw_trip_id")
        match = bundle.index.match_trip(raw_trip, service_date)
        if match.trip_id is None or match.trip_id not in active_ids:
            diagnostics["unmatched_observations"] += 1
            continue
        key = (match.trip_id, str(row.get("vehicle_id") or ""), str(row.get("endpoint_id") or ""))
        groups.setdefault(key, []).append(row)

    arrivals: list[Arrival] = []
    for (trip_id, _vehicle_id, _endpoint_id), rows in groups.items():
        entries = bundle.stop_times.get(trip_id, [])
        if not entries:
            diagnostics["trips_without_stop_times"] += 1
            continue
        line = _prepare_line(bundle, trip_id)
        if line is None:
            diagnostics["trips_without_geometry"] += 1
            continue
        # The projected line is in meters; build the forward transform from geographic geometry.
        geo = _geographic_line(bundle, trip_id)
        assert geo is not None
        forward, _ = _projector(geo)
        points: list[tuple[float, int]] = []
        for row in sorted(rows, key=lambda r: (int(r["vehicle_timestamp"]), int(r["fetched_at"]))):
            timestamp = int(row["vehicle_timestamp"])
            if points and points[-1][1] == timestamp:
                points[-1] = (points[-1][0], timestamp)
            x, y = forward.transform(float(row["lon"]), float(row["lat"]))
            point = Point(x, y)
            if line.distance(point) > max_snap_distance_meters:
                continue
            progress = float(line.project(point))
            if points and progress < points[-1][0] - 1e-6:
                # GPS noise or a loop that returns near an earlier shape point.
                continue
            if points and abs(progress - points[-1][0]) < 1e-6:
                continue
            points.append((progress, timestamp))
        if len(points) < 2:
            continue
        # Anchor the inverse transform for stops by mapping their geometry onto the line.
        last_stop_progress = -math.inf
        seen_stop_ids: set[str] = set()
        for entry in entries:
            stop_latlon = bundle.stops.get(entry.stop_id)
            if stop_latlon is None or entry.stop_id in seen_stop_ids:
                continue
            seen_stop_ids.add(entry.stop_id)
            sx, sy = forward.transform(stop_latlon[1], stop_latlon[0])
            stop_point = Point(sx, sy)
            if line.distance(stop_point) > max_snap_distance_meters:
                continue
            stop_progress = float(line.project(stop_point))
            if stop_progress <= last_stop_progress + 1e-6:
                diagnostics["loop_or_backward_stops_skipped"] += 1
                continue
            last_stop_progress = stop_progress
            if stop_progress < points[0][0] or stop_progress > points[-1][0]:
                diagnostics["stops_outside_observed_progress"] += 1
                continue
            for (s0, t0), (s1, t1) in zip(points, points[1:]):
                if s0 <= stop_progress <= s1 and s1 > s0:
                    fraction = (stop_progress - s0) / (s1 - s0)
                    observed = t0 + fraction * (t1 - t0)
                    scheduled = _scheduled_epoch(service_date, entry.arrival_seconds)
                    row = bundle.index.trips[trip_id]
                    arrivals.append(
                        Arrival(
                            feed_id=bundle.feed_id,
                            trip_id=trip_id,
                            route_id=(row.get("route_id") or row.get("route_short_name") or "unknown"),
                            direction_id=bundle.directions.get(trip_id, ""),
                            stop_id=entry.stop_id,
                            stop_sequence=entry.stop_sequence,
                            scheduled_seconds=entry.arrival_seconds,
                            scheduled_epoch=scheduled,
                            observed_epoch=observed,
                            delay_seconds=observed - scheduled,
                        )
                    )
                    break
    return arrivals, diagnostics


def _geographic_line(bundle: ScheduleBundle, trip_id: str) -> list[tuple[float, float]] | None:
    row = bundle.index.trips.get(trip_id)
    if row is None:
        return None
    shape_id = (row.get("shape_id") or "").strip()
    shape = bundle.shapes.get(shape_id) if shape_id else None
    if shape:
        return shape
    stop_ids = [entry.stop_id for entry in bundle.stop_times.get(trip_id, [])]
    return [bundle.stops[sid] for sid in stop_ids if sid in bundle.stops] or None


def aggregate_daily(
    registry: Registry,
    observations: list[dict[str, Any]],
    bundles: dict[str, ScheduleBundle],
    service_date: date,
    coverage_by_feed: dict[str, float | None],
    *,
    api: ApiSettings | None = None,
) -> dict[str, Any]:
    """Compute publication-gated per-route and per-feed metrics."""
    settings = api or registry.api
    rows_for_date = [r for r in observations if _service_date_matches(int(r["fetched_at"]), service_date)]
    arrivals_by_feed: dict[str, list[Arrival]] = {}
    diagnostics_by_feed: dict[str, dict[str, int]] = {}
    observed_trip_ids: dict[str, set[str]] = {}
    for feed_id, bundle in bundles.items():
        feed_rows = [r for r in rows_for_date if r.get("feed_id") == feed_id]
        observed_trip_ids[feed_id] = set()
        for row in feed_rows:
            if not row.get("is_eligible"):
                continue
            match = bundle.index.match_trip(row.get("raw_trip_id"), service_date)
            if match.trip_id is not None:
                observed_trip_ids[feed_id].add(match.trip_id)
        arrivals, diagnostics = extract_arrivals(
            feed_rows,
            bundle,
            service_date,
            max_snap_distance_meters=settings.max_snap_distance_meters,
        )
        arrivals_by_feed[feed_id] = arrivals
        diagnostics_by_feed[feed_id] = diagnostics

    feeds: dict[str, Any] = {}
    flat_routes: list[dict[str, Any]] = []
    for feed_id, bundle in bundles.items():
        feed_rows = [r for r in rows_for_date if r.get("feed_id") == feed_id]
        coverage = coverage_by_feed.get(feed_id)
        adequate = coverage is not None and coverage >= settings.minimum_sampling_coverage
        service = registry.get(feed_id)
        active_trips = bundle.index.active_trip_ids(service_date)
        observed_ids = observed_trip_ids[feed_id] & active_trips
        arrivals = arrivals_by_feed[feed_id]
        early_limit, late_limit = settings.otp_early_seconds, settings.otp_late_seconds

        scheduled_by_route: dict[str, int] = {}
        observed_by_route: dict[str, int] = {}
        for trip_id in active_trips:
            route = bundle.index.trips[trip_id].get("route_id", "unknown")
            scheduled_by_route[route] = scheduled_by_route.get(route, 0) + 1
        for trip_id in observed_ids:
            route = bundle.index.trips[trip_id].get("route_id", "unknown")
            observed_by_route[route] = observed_by_route.get(route, 0) + 1

        # EWT is computed per route/stop/direction only for high-frequency corridors.
        ewt_groups: dict[tuple[str, str, str], list[Arrival]] = {}
        for arrival in arrivals:
            ewt_groups.setdefault(
                (arrival.route_id, arrival.stop_id, arrival.direction_id), []
            ).append(arrival)
        scheduled_headways: dict[tuple[str, str, str], list[float]] = {}
        for trip_id in active_trips:
            trip_row = bundle.index.trips[trip_id]
            route = trip_row.get("route_id", "unknown")
            direction = bundle.directions.get(trip_id, "")
            for entry in bundle.stop_times.get(trip_id, []):
                key = (route, entry.stop_id, direction)
                scheduled_headways.setdefault(key, []).append(
                    _scheduled_epoch(service_date, entry.arrival_seconds) / 60.0
                )
        ewt_by_route: dict[str, dict[str, Any]] = {}
        for key, group in ewt_groups.items():
            route, _stop, _direction = key
            if not adequate or len(group) < 2:
                continue
            sorted_group = sorted(group, key=lambda a: a.observed_epoch)
            actual_minutes = [a.observed_epoch / 60.0 for a in sorted_group]
            headways = [b - a for a, b in zip(actual_minutes, actual_minutes[1:]) if b > a]
            scheduled_values = sorted(set(scheduled_headways.get(key, [])))
            sched_headways = [b - a for a, b in zip(scheduled_values, scheduled_values[1:]) if b > a]
            scheduled_headway = _median(sched_headways)
            if (
                scheduled_headway is None
                or scheduled_headway <= 0
                or scheduled_headway > settings.high_frequency_headway_seconds / 60.0
                or len(headways) < settings.minimum_ewt_headways
            ):
                continue
            value = excess_wait_time(headways, scheduled_headway)
            aggregate = ewt_by_route.setdefault(route, {"weighted": 0.0, "weight": 0, "groups": 0})
            aggregate["weighted"] += value * len(headways)
            aggregate["weight"] += len(headways)
            aggregate["groups"] += 1

        routes: dict[str, Any] = {}
        all_routes = sorted(set(scheduled_by_route) | {a.route_id for a in arrivals})
        for route_id in all_routes:
            route_arrivals = [a for a in arrivals if a.route_id == route_id]
            matched = len(route_arrivals)
            on_time = sum(-early_limit <= a.delay_seconds <= late_limit for a in route_arrivals)
            route_published = adequate and matched >= settings.minimum_matched_arrivals
            scheduled_n = scheduled_by_route.get(route_id, 0)
            observed_n = observed_by_route.get(route_id, 0)
            ewt = ewt_by_route.get(route_id)
            ewt_minutes = round(ewt["weighted"] / ewt["weight"], 3) if ewt and adequate else None
            routes[route_id] = {
                "scheduled_trips": scheduled_n,
                "observed_trips": observed_n,
                "ghost_candidates": scheduled_n - observed_n if adequate else None,
                "ghost_rate_percent": round((scheduled_n - observed_n) / scheduled_n * 100.0, 3)
                if adequate and scheduled_n
                else None,
                "matched_arrivals": matched,
                "on_time_arrivals": on_time,
                "early_arrivals": sum(a.delay_seconds < -early_limit for a in route_arrivals),
                "late_arrivals": sum(a.delay_seconds > late_limit for a in route_arrivals),
                "otp_percent": _safe_pct(on_time, matched) if route_published else None,
                "ewt_minutes": ewt_minutes,
                "ewt_headways": ewt["weight"] if ewt and adequate else 0,
                "ewt_stop_groups": ewt["groups"] if ewt and adequate else 0,
                "publication_status": "published" if route_published else "insufficient_data",
                "coverage_adequate": adequate,
            }
            flat_routes.append(
                {
                    "service_date": service_date.isoformat(),
                    "feed_id": feed_id,
                    "city": service.city,
                    "mode": service.mode,
                    "route_id": route_id,
                    "coverage_ratio": coverage,
                    "coverage_adequate": adequate,
                    "publication_status": routes[route_id]["publication_status"],
                    **{k: v for k, v in routes[route_id].items() if k not in {"publication_status", "coverage_adequate"}},
                }
            )

        matched_total = len(arrivals)
        on_time_total = sum(-early_limit <= a.delay_seconds <= late_limit for a in arrivals)
        scheduled_total = len(active_trips)
        observed_total = len(observed_ids)
        feed_published = adequate and matched_total >= settings.minimum_matched_arrivals
        ewt_values = ewt_by_route.values()
        total_weight = sum(int(v["weight"]) for v in ewt_values)
        feed_ewt = (
            round(sum(v["weighted"] for v in ewt_values) / total_weight, 3)
            if adequate and total_weight
            else None
        )
        feeds[feed_id] = {
            "name": service.name,
            "city": service.city,
            "region": service.region,
            "mode": service.mode,
            "attribution": service.attribution,
            "coverage_ratio": coverage,
            "coverage_adequate": adequate,
            "publication_status": "published" if feed_published else "insufficient_data",
            "scheduled_trips": scheduled_total,
            "observed_trips": observed_total,
            "ghost_candidates": scheduled_total - observed_total if adequate else None,
            "ghost_rate_percent": _safe_pct(scheduled_total - observed_total, scheduled_total) if adequate else None,
            "matched_arrivals": matched_total,
            "on_time_arrivals": on_time_total,
            "otp_percent": _safe_pct(on_time_total, matched_total) if feed_published else None,
            "ewt_minutes": feed_ewt,
            "routes": routes,
            "diagnostics": diagnostics_by_feed[feed_id],
            "observation_rows": len(feed_rows),
        }
    flat_routes.sort(key=lambda row: (row["feed_id"], row["route_id"]))
    return {
        "schema_version": "1.0.0",
        "kind": "daily-transit-reliability",
        "service_date": service_date.isoformat(),
        "timezone": registry.timezone,
        "attribution": registry.source.get("attribution", ""),
        "licence": registry.source.get("licence", "CC BY 4.0"),
        "published_feeds": sum(1 for f in feeds.values() if f["publication_status"] == "published"),
        "insufficient_feeds": sum(1 for f in feeds.values() if f["publication_status"] != "published"),
        "thresholds": {
            "minimum_sampling_coverage": settings.minimum_sampling_coverage,
            "minimum_matched_arrivals": settings.minimum_matched_arrivals,
            "minimum_ewt_headways": settings.minimum_ewt_headways,
            "otp_early_seconds": early_limit,
            "otp_late_seconds": late_limit,
            "high_frequency_headway_seconds": settings.high_frequency_headway_seconds,
        },
        "feeds": feeds,
        "routes": flat_routes,
    }


def default_expected_captures(registry: Registry, service_date: date) -> float:
    cadence = registry.api.min_request_interval_seconds * max(1, len(registry.realtime_endpoints()))
    return operating_window_seconds(service_date) / cadence


def coverage_from_captures(
    registry: Registry, service_date: date, captures: list[dict[str, Any]]
) -> dict[str, float]:
    expected = default_expected_captures(registry, service_date)
    counts: dict[str, int] = {service.id: 0 for service in registry.realtime_services()}
    for capture in captures:
        if capture.get("status") != "ok":
            continue
        timestamp = capture.get("requested_at")
        if not isinstance(timestamp, int) or not _service_date_matches(timestamp, service_date):
            continue
        if datetime.fromtimestamp(timestamp, tz=MYT).date() != service_date:
            continue
        feed_id = capture.get("feed_id")
        if feed_id in counts:
            counts[feed_id] += 1
    return {
        feed_id: round(min(1.0, count / expected), 6) if expected else 0.0
        for feed_id, count in counts.items()
    }


def build_scorecard_index(latest_result: dict[str, Any], days: list[str]) -> dict[str, Any]:
    """Project the latest daily result into the static dashboard's index contract.

    Only gated, non-null values become scorecard metrics. Insufficient feeds remain
    listed with a reason and zero metrics so the UI can say why nothing is shown.
    """
    services: list[dict[str, Any]] = []
    for feed_id, feed in latest_result.get("feeds", {}).items():
        measured = feed.get("publication_status") == "published"
        metrics: list[dict[str, Any]] = []
        reason: str | None = None
        if measured:
            if feed.get("otp_percent") is not None:
                metrics.append(
                    {
                        "id": "otp_percent",
                        "label": "On-time stop arrivals",
                        "value": feed["otp_percent"],
                        "unit": "%",
                        "hint": "Matched arrivals within -60 s to +300 s of schedule, gated by coverage.",
                    }
                )
            if feed.get("ewt_minutes") is not None:
                metrics.append(
                    {
                        "id": "ewt_minutes",
                        "label": "Excess wait time",
                        "value": feed["ewt_minutes"],
                        "unit": "minutes",
                        "hint": "Bunching estimate on eligible high-frequency stop/direction groups.",
                    }
                )
            if feed.get("ghost_rate_percent") is not None:
                metrics.append(
                    {
                        "id": "ghost_rate_percent",
                        "label": "Ghost-bus candidate rate",
                        "value": feed["ghost_rate_percent"],
                        "unit": "%",
                        "hint": "Active trips with no eligible trajectory sample at adequate collector coverage; candidates, not confirmed cancellations.",
                    }
                )
        else:
            coverage = feed.get("coverage_ratio")
            threshold = latest_result.get("thresholds", {}).get("minimum_sampling_coverage", 0.9)
            if coverage is not None and coverage < threshold:
                reason = (
                    f"Collector coverage {coverage:.4g} is below the {threshold:g} minimum; "
                    "no punctuality score is published."
                )
            else:
                minimum = latest_result.get("thresholds", {}).get("minimum_matched_arrivals", 10)
                reason = (
                    f"Only {feed.get('matched_arrivals', 0)} matched stop arrivals; "
                    f"at least {minimum} are required before OTP is published."
                )
        services.append(
            {
                "id": feed_id,
                "name": feed.get("name", feed_id),
                "status": "measured" if measured and metrics else "insufficient",
                "reason": reason,
                "metrics": metrics if measured else [],
            }
        )
    measured_count = sum(service["status"] == "measured" for service in services)
    insufficient_count = len(services) - measured_count
    if measured_count == 0:
        status = "insufficient" if services else "empty"
        message = (
            "No feed passed the evidence gates yet. Metrics are withheld rather than shown as zero."
            if services
            else "No verified scorecard has been published yet."
        )
    elif insufficient_count:
        status = "partial"
        message = "Some feeds have sufficient evidence; others remain withheld."
    else:
        status = "available"
        message = "All listed feeds passed their evidence gates for this service date."
    latest = days[-1] if days else latest_result.get("service_date")
    return {
        "schema_version": "1.0.0",
        "kind": "reliability-index",
        "generated_at": None,
        "status": status,
        "message": message,
        "latest": latest,
        "latest_service_date": latest,
        "days": days,
        "services": services,
        "thresholds": latest_result.get("thresholds", {}),
        "note": (
            "Only metrics that pass coverage and sample thresholds are published; "
            "null or absent metrics mean insufficient evidence, not good performance. "
            "Ghost figures are candidates, not confirmed cancellations."
        ),
    }


def write_daily_outputs(result: dict[str, Any], output_dir: Path, *, web_dir: Path | None = None) -> dict[str, Path]:
    day = result["service_date"]
    year, month = day.split("-")[:2]
    target = output_dir / year / month
    target.mkdir(parents=True, exist_ok=True)
    json_path = target / f"{day}_summary.json"
    atomic_write_json(json_path, result)

    rows = result["routes"]
    columns = [
        "service_date",
        "feed_id",
        "city",
        "mode",
        "route_id",
        "coverage_ratio",
        "coverage_adequate",
        "publication_status",
        "scheduled_trips",
        "observed_trips",
        "ghost_candidates",
        "ghost_rate_percent",
        "matched_arrivals",
        "on_time_arrivals",
        "early_arrivals",
        "late_arrivals",
        "otp_percent",
        "ewt_minutes",
        "ewt_headways",
        "ewt_stop_groups",
    ]
    csv_path = target / f"{day}_summary.csv"
    buffer = io.StringIO(newline="")
    writer = csv.DictWriter(buffer, fieldnames=columns)
    writer.writeheader()
    for row in rows:
        writer.writerow({key: ("" if row.get(key) is None else row.get(key)) for key in columns})
    from pipeline.common import atomic_write_bytes

    atomic_write_bytes(csv_path, buffer.getvalue().encode("utf-8"))
    parquet_path = target / f"{day}_summary.parquet"
    schema = pa.schema(
        [
            ("service_date", pa.string()),
            ("feed_id", pa.string()),
            ("city", pa.string()),
            ("mode", pa.string()),
            ("route_id", pa.string()),
            ("coverage_ratio", pa.float64()),
            ("coverage_adequate", pa.bool_()),
            ("publication_status", pa.string()),
            ("scheduled_trips", pa.int64()),
            ("observed_trips", pa.int64()),
            ("ghost_candidates", pa.int64()),
            ("ghost_rate_percent", pa.float64()),
            ("matched_arrivals", pa.int64()),
            ("on_time_arrivals", pa.int64()),
            ("early_arrivals", pa.int64()),
            ("late_arrivals", pa.int64()),
            ("otp_percent", pa.float64()),
            ("ewt_minutes", pa.float64()),
            ("ewt_headways", pa.int64()),
            ("ewt_stop_groups", pa.int64()),
        ]
    )
    parquet_table = pa.table(
        {field.name: [row.get(field.name) for row in rows] for field in schema}, schema=schema
    )
    pq.write_table(parquet_table, parquet_path, compression="zstd")
    paths = {"json": json_path, "csv": csv_path, "parquet": parquet_path}
    if web_dir is not None:
        web_dir.mkdir(parents=True, exist_ok=True)
        atomic_write_json(web_dir / f"daily-{day}.json", result)
        previous_days: set[str] = set()
        index_path = web_dir / "index.json"
        if index_path.is_file():
            try:
                previous_index = json.loads(index_path.read_text(encoding="utf-8"))
                previous_days.update(
                    item for item in previous_index.get("days", []) if isinstance(item, str)
                )
            except (OSError, json.JSONDecodeError):
                pass
        # Also discover generated files so a fresh web directory/rerun reconstructs history.
        previous_days.update(path.stem.removeprefix("daily-") for path in web_dir.glob("daily-*.json"))
        previous_days.add(day)
        days = sorted(previous_days)
        latest_path = web_dir / f"daily-{days[-1]}.json"
        latest_result = result
        if latest_path.is_file():
            try:
                latest_result = json.loads(latest_path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                latest_result = result
        atomic_write_json(index_path, build_scorecard_index(latest_result, days))
    return paths
