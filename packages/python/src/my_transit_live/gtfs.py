"""Offline static-GTFS indexing, service-day matching and atomic local cache."""

from __future__ import annotations

import csv
import hashlib
import io
import json
import os
import re
import tempfile
import zipfile
from dataclasses import dataclass
from datetime import date, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from .errors import ConfigurationError
from .normalize import TripMatch, match_trip_id

_FEED_ID = re.compile(r"^[a-z0-9][a-z0-9-]*$")
_WEEKDAY_COLUMNS = (
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
)


def _rows(archive: zipfile.ZipFile, name: str) -> list[dict[str, str]]:
    try:
        data = archive.read(name)
    except KeyError:
        return []
    return list(csv.DictReader(io.StringIO(data.decode("utf-8-sig", errors="replace"))))


def _parse_date(value: str) -> date:
    return datetime.strptime(value.strip(), "%Y%m%d").date()


@dataclass(frozen=True)
class GTFSIndex:
    """Immutable static schedule slice used for deterministic trip matching."""

    trips: dict[str, dict[str, str]]
    routes: dict[str, dict[str, str]]
    calendar: tuple[dict[str, str], ...]
    calendar_dates: tuple[dict[str, str], ...]
    trips_with_stops: frozenset[str]

    def active_service_ids(self, service_date: date) -> frozenset[str]:
        active: set[str] = set()
        weekday = _WEEKDAY_COLUMNS[service_date.weekday()]
        for row in self.calendar:
            service_id = row.get("service_id", "").strip()
            if not service_id:
                continue
            try:
                start = _parse_date(row.get("start_date", ""))
                end = _parse_date(row.get("end_date", ""))
            except ValueError:
                continue
            if start <= service_date <= end and row.get(weekday, "").strip() == "1":
                active.add(service_id)
        for row in self.calendar_dates:
            if row.get("date", "").strip() != service_date.strftime("%Y%m%d"):
                continue
            service_id = row.get("service_id", "").strip()
            exception = row.get("exception_type", "").strip()
            if exception == "1":
                active.add(service_id)
            elif exception == "2":
                active.discard(service_id)
        return frozenset(active)

    def active_trip_ids(self, service_date: date) -> frozenset[str]:
        service_ids = self.active_service_ids(service_date)
        return frozenset(
            trip_id
            for trip_id, row in self.trips.items()
            if row.get("service_id", "").strip() in service_ids
        )

    def match_trip(self, raw_trip_id: str | None, service_date: date) -> TripMatch:
        return match_trip_id(raw_trip_id, self.active_trip_ids(service_date))

    def route_metadata(self, route_id: str | None) -> dict[str, str] | None:
        """Return route metadata, including when a trip lacks stop_times rows."""
        if route_id is None:
            return None
        row = self.routes.get(route_id)
        return dict(row) if row is not None else None

    def has_stop_times(self, trip_id: str) -> bool:
        return trip_id in self.trips_with_stops


def parse_gtfs_zip(payload: bytes) -> GTFSIndex:
    """Build an index from a GTFS ZIP; required files may be absent (empty index)."""
    try:
        archive = zipfile.ZipFile(io.BytesIO(payload))
    except (zipfile.BadZipFile, ValueError) as exc:
        raise ConfigurationError(f"Invalid GTFS ZIP: {exc}") from exc
    with archive:
        for info in archive.infolist():
            normalized = info.filename.replace("\\", "/")
            if normalized.startswith("/") or ".." in normalized.split("/"):
                raise ConfigurationError(f"Unsafe ZIP member path: {info.filename!r}")

        trip_rows = _rows(archive, "trips.txt")
        trips = {
            row["trip_id"].strip(): row
            for row in trip_rows
            if row.get("trip_id", "").strip()
        }
        routes = {
            row["route_id"].strip(): row
            for row in _rows(archive, "routes.txt")
            if row.get("route_id", "").strip()
        }
        stop_times_trips: set[str] = set()
        try:
            with archive.open("stop_times.txt") as handle:
                reader = csv.DictReader(io.TextIOWrapper(handle, encoding="utf-8-sig", errors="replace"))
                for row in reader:
                    trip_id = (row.get("trip_id") or "").strip()
                    if trip_id:
                        stop_times_trips.add(trip_id)
        except KeyError:
            pass
        return GTFSIndex(
            trips=trips,
            routes=routes,
            calendar=tuple(_rows(archive, "calendar.txt")),
            calendar_dates=tuple(_rows(archive, "calendar_dates.txt")),
            trips_with_stops=frozenset(stop_times_trips),
        )


def service_date_for_timestamp(timestamp: int, timezone: str = "Asia/Kuala_Lumpur") -> date:
    return datetime.fromtimestamp(timestamp, tz=ZoneInfo(timezone)).date()


def default_cache_dir() -> Path:
    override = os.environ.get("MY_TRANSIT_LIVE_CACHE")
    if override:
        return Path(override).expanduser()
    return Path.home() / ".cache" / "my-transit-live"


class GTFSCache:
    """Atomic disk cache for downloaded static GTFS archives and manifests."""

    def __init__(self, root: str | os.PathLike[str] | None = None) -> None:
        self.root = Path(root).expanduser() if root is not None else default_cache_dir()

    def _dir(self, feed_id: str) -> Path:
        if not _FEED_ID.fullmatch(feed_id):
            raise ConfigurationError(f"Unsafe feed id: {feed_id!r}")
        return self.root / "static" / feed_id

    def store(
        self,
        feed_id: str,
        payload: bytes,
        *,
        source_url: str,
        retrieved_at: int,
    ) -> dict:
        directory = self._dir(feed_id)
        directory.mkdir(parents=True, exist_ok=True)
        digest = hashlib.sha256(payload).hexdigest()
        _atomic_write(directory / "current.zip", payload)
        manifest = {
            "feed_id": feed_id,
            "source_url": source_url,
            "retrieved_at": retrieved_at,
            "sha256": digest,
            "size_bytes": len(payload),
        }
        _atomic_write(
            directory / "manifest.json",
            json.dumps(manifest, indent=2, sort_keys=True).encode("utf-8"),
        )
        return manifest

    def load_payload(self, feed_id: str) -> bytes | None:
        path = self._dir(feed_id) / "current.zip"
        return path.read_bytes() if path.is_file() else None

    def load_manifest(self, feed_id: str) -> dict | None:
        path = self._dir(feed_id) / "manifest.json"
        return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else None

    def load_index(self, feed_id: str) -> GTFSIndex | None:
        payload = self.load_payload(feed_id)
        return parse_gtfs_zip(payload) if payload is not None else None

    def clear(self, feed_id: str) -> None:
        directory = self._dir(feed_id)
        for name in ("current.zip", "manifest.json"):
            path = directory / name
            if path.exists():
                path.unlink()


def _atomic_write(target: Path, data: bytes) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(dir=target.parent, prefix=".tmp-")
    try:
        with os.fdopen(descriptor, "wb") as handle:
            handle.write(data)
        os.replace(temporary, target)
    except BaseException:
        if os.path.exists(temporary):
            os.unlink(temporary)
        raise
