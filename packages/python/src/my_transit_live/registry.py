"""Load and validate the canonical feed registry."""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from .errors import ConfigurationError, FeedNotFoundError


@dataclass(frozen=True)
class Service:
    id: str
    name: str
    city: str
    region: str
    mode: str
    static_urls: tuple[str, ...]
    realtime_urls: tuple[str, ...]
    static_only: bool
    bbox: tuple[float, float, float, float] | None
    bbox_provenance: str
    trip_id_strategy: str
    attribution: str

    @property
    def has_realtime(self) -> bool:
        return bool(self.realtime_urls) and not self.static_only


@dataclass(frozen=True)
class ApiSettings:
    base_url: str
    requests_per_minute: int
    min_request_interval_seconds: float
    stale_after_seconds: int
    future_skew_seconds: int
    arrival_radius_meters: float
    otp_early_seconds: int
    otp_late_seconds: int
    high_frequency_headway_seconds: int
    minimum_sampling_coverage: float
    minimum_ewt_headways: int
    minimum_matched_arrivals: int = 10
    max_snap_distance_meters: float = 100.0


@dataclass(frozen=True)
class Registry:
    schema_version: str
    timezone: str
    source: dict
    api: ApiSettings
    services: tuple[Service, ...]

    def get(self, service_id: str) -> Service:
        for service in self.services:
            if service.id == service_id:
                return service
        raise FeedNotFoundError(f"Unknown feed {service_id!r}")

    def realtime_services(self) -> tuple[Service, ...]:
        return tuple(s for s in self.services if s.has_realtime)

    def static_services(self) -> tuple[Service, ...]:
        return tuple(s for s in self.services if s.static_urls)

    def realtime_endpoints(self) -> tuple[tuple[str, str], ...]:
        return tuple(
            (service.id, url)
            for service in self.services
            for url in service.realtime_urls
        )

    def static_endpoints(self) -> tuple[tuple[str, str], ...]:
        return tuple(
            (service.id, url)
            for service in self.services
            for url in service.static_urls
        )

    def to_dict(self) -> dict:
        return {
            "schema_version": self.schema_version,
            "timezone": self.timezone,
            "source": self.source,
            "api": self.api.__dict__,
            "services": [
                {
                    "id": s.id,
                    "name": s.name,
                    "city": s.city,
                    "region": s.region,
                    "mode": s.mode,
                    "static_urls": list(s.static_urls),
                    "realtime_urls": list(s.realtime_urls),
                    "static_only": s.static_only,
                    "bbox": list(s.bbox) if s.bbox is not None else None,
                    "bbox_provenance": s.bbox_provenance,
                    "trip_id_strategy": s.trip_id_strategy,
                    "attribution": s.attribution,
                }
                for s in self.services
            ],
        }


def endpoint_id_from_url(url: str) -> str:
    """Return a stable endpoint name such as rapid-bus-kl or mybas-seremban-a."""
    parsed = urlparse(url)
    category = parse_qs(parsed.query).get("category")
    if category and category[0]:
        return category[0]
    parts = [p for p in parsed.path.split("/") if p]
    if not parts:
        raise ConfigurationError(f"Endpoint URL has no identifier: {url}")
    return parts[-1]


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise ConfigurationError(message)


def _parse_service(raw: dict) -> Service:
    try:
        bbox = raw.get("bbox")
        parsed_bbox = tuple(float(v) for v in bbox) if bbox is not None else None
        if parsed_bbox is not None:
            _require(len(parsed_bbox) == 4, f"{raw.get('id')}: bbox needs four coordinates")
            min_lon, min_lat, max_lon, max_lat = parsed_bbox
            _require(-180 <= min_lon < max_lon <= 180, f"{raw.get('id')}: invalid longitude bounds")
            _require(-90 <= min_lat < max_lat <= 90, f"{raw.get('id')}: invalid latitude bounds")
        static_urls = raw.get("static_urls") or ([raw["static_url"]] if raw.get("static_url") else [])
        realtime_urls = raw.get("realtime_urls", [])
        _require(bool(raw.get("id")), "service is missing an id")
        _require(bool(raw.get("name")), f"{raw.get('id')}: service is missing a name")
        _require(bool(static_urls), f"{raw.get('id')}: service has no static URL")
        _require(bool(realtime_urls) or bool(raw.get("static_only")), f"{raw.get('id')}: realtime_urls is empty without static_only")
        return Service(
            id=str(raw["id"]),
            name=str(raw["name"]),
            city=str(raw.get("city", "")),
            region=str(raw.get("region", "")),
            mode=str(raw.get("mode", "UNKNOWN")),
            static_urls=tuple(static_urls),
            realtime_urls=tuple(realtime_urls),
            static_only=bool(raw.get("static_only", False)),
            bbox=parsed_bbox,  # type: ignore[arg-type]
            bbox_provenance=str(raw.get("bbox_provenance", "")),
            trip_id_strategy=str(raw.get("trip_id_strategy", "exact_then_prefix")),
            attribution=str(raw.get("attribution", "")),
        )
    except (KeyError, TypeError, ValueError) as exc:
        raise ConfigurationError(f"Invalid service entry: {exc}") from exc


def parse_registry(payload: dict) -> Registry:
    try:
        raw_api = payload["api"]
        api = ApiSettings(**{k: raw_api[k] for k in ApiSettings.__dataclass_fields__})
        services = tuple(_parse_service(item) for item in payload["services"])
        _require(bool(services), "registry has no services")
        ids = [s.id for s in services]
        _require(len(ids) == len(set(ids)), "service ids must be unique")
        for s in services:
            if s.bbox is None:
                continue
        return Registry(
            schema_version=str(payload.get("schema_version", "")),
            timezone=str(payload.get("timezone", "Asia/Kuala_Lumpur")),
            source=dict(payload.get("source", {})),
            api=api,
            services=services,
        )
    except (KeyError, TypeError, ValueError) as exc:
        raise ConfigurationError(f"Invalid registry: {exc}") from exc


def _default_path() -> Path | None:
    env = os.environ.get("MY_TRANSIT_LIVE_CONFIG")
    if env:
        return Path(env).expanduser()
    here = Path(__file__).resolve()
    candidates = [
        here.parents[4] / "config" / "feeds.json",
        here.parent / "_bundled_feeds.json",
        here.parent / "_registry" / "feeds.json",
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def load_registry(path: str | os.PathLike[str] | None = None) -> Registry:
    chosen = Path(path).expanduser() if path is not None else _default_path()
    if chosen is None or not chosen.is_file():
        raise ConfigurationError(
            "Could not locate feeds.json. Pass path= or set MY_TRANSIT_LIVE_CONFIG."
        )
    try:
        payload = json.loads(chosen.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ConfigurationError(f"Could not read registry at {chosen}: {exc}") from exc
    return parse_registry(payload)
