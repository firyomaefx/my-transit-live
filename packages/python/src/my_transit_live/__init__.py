"""my-transit-live: typed, defensive access to Malaysia's GTFS feeds."""

from .client import AsyncTransitClient, TransitClient
from .errors import (
    ConfigurationError,
    FeedDecodeError,
    FeedFetchError,
    FeedNotFoundError,
    MyTransitError,
    StaticFeedUnavailableError,
)
from .geo import to_geojson
from .gtfs import GTFSCache, GTFSIndex, parse_gtfs_zip
from .normalize import canonical_json, decode_vehicle_positions, match_trip_id
from .rate_limit import AsyncRateLimiter
from .registry import Registry, Service, load_registry
from .models import FeedIssue, FeedSnapshot, FeedStats, VehicleObservation

__version__ = "0.1.0"

__all__ = [
    "AsyncRateLimiter",
    "AsyncTransitClient",
    "ConfigurationError",
    "FeedDecodeError",
    "FeedFetchError",
    "FeedIssue",
    "FeedNotFoundError",
    "FeedSnapshot",
    "FeedStats",
    "GTFSCache",
    "GTFSIndex",
    "MyTransitError",
    "Registry",
    "Service",
    "StaticFeedUnavailableError",
    "TransitClient",
    "VehicleObservation",
    "canonical_json",
    "decode_vehicle_positions",
    "load_registry",
    "match_trip_id",
    "parse_gtfs_zip",
    "to_geojson",
    "__version__",
]
