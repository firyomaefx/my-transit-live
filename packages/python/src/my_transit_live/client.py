"""Async and synchronous clients for the documented data.gov.my GTFS feeds."""

from __future__ import annotations

import time
from collections.abc import Callable
from datetime import date
from typing import Any

import httpx

from .errors import (
    ConfigurationError,
    FeedFetchError,
    StaticFeedUnavailableError,
)
from .gtfs import GTFSCache, GTFSIndex, parse_gtfs_zip, service_date_for_timestamp
from .models import FeedSnapshot, VehicleObservation
from .normalize import decode_vehicle_positions, merge_snapshots
from .rate_limit import AsyncRateLimiter
from .registry import Registry, endpoint_id_from_url, load_registry


def merge_static_indexes(indexes: list[GTFSIndex]) -> GTFSIndex:
    """Combine the two Seremban operator schedules without collapsing their IDs."""
    if len(indexes) == 1:
        return indexes[0]
    return GTFSIndex(
        trips={k: v for index in indexes for k, v in index.trips.items()},
        routes={k: v for index in indexes for k, v in index.routes.items()},
        calendar=tuple(row for index in indexes for row in index.calendar),
        calendar_dates=tuple(row for index in indexes for row in index.calendar_dates),
        trips_with_stops=frozenset().union(*(i.trips_with_stops for i in indexes)),
    )


def _retry_after_seconds(response: httpx.Response) -> float:
    value = response.headers.get("retry-after")
    if value is None:
        return 30.0
    try:
        return max(0.0, float(value))
    except ValueError:
        return 30.0


class AsyncTransitClient:
    """Async SDK client. One instance shares its request limiter across calls."""

    def __init__(
        self,
        *,
        registry: Registry | None = None,
        http_client: httpx.AsyncClient | None = None,
        cache: GTFSCache | None = None,
        limiter: AsyncRateLimiter | None = None,
        clock: Callable[[], float] = time.time,
        timeout_seconds: float = 20.0,
    ) -> None:
        self.registry = registry or load_registry()
        self.cache = cache or GTFSCache()
        self._clock = clock
        self._owns_http = http_client is None
        self._http = http_client or httpx.AsyncClient(
            follow_redirects=True,
            timeout=timeout_seconds,
            headers={"Accept": "*/*", "User-Agent": "my-transit-live/0.1.0"},
        )
        self._limiter = limiter or AsyncRateLimiter(
            self.registry.api.min_request_interval_seconds
        )

    async def __aenter__(self) -> "AsyncTransitClient":
        return self

    async def __aexit__(self, *_: object) -> None:
        await self.aclose()

    async def aclose(self) -> None:
        if self._owns_http:
            await self._http.aclose()

    async def _get(self, url: str) -> bytes:
        for attempt in range(3):
            await self._limiter.wait()
            try:
                response = await self._http.get(url)
            except httpx.HTTPError as exc:
                raise FeedFetchError(url, f"Request failed: {exc}") from exc
            if response.status_code == 429 and attempt < 2:
                delay = _retry_after_seconds(response)
                self._limiter.defer(delay)
                if delay > 0:
                    import asyncio

                    await asyncio.sleep(min(delay, 120.0))
                continue
            if response.status_code < 200 or response.status_code >= 300:
                raise FeedFetchError(
                    url,
                    f"Upstream returned HTTP {response.status_code}",
                    status_code=response.status_code,
                )
            return response.content
        raise FeedFetchError(url, "Upstream rate limit persisted after retries", 429)  # pragma: no cover

    async def get_vehicle_positions(
        self,
        feed_id: str,
        *,
        reconcile: bool = False,
        service_date: date | None = None,
    ) -> FeedSnapshot:
        """Fetch and normalize one logical feed; Seremban merges both operators."""
        service = self.registry.get(feed_id)
        if service.static_only or not service.realtime_urls:
            raise StaticFeedUnavailableError(f"{feed_id} currently has no supported realtime feed")

        index = self.load_static_index(feed_id) if reconcile else None
        snapshots: list[FeedSnapshot] = []
        for url in service.realtime_urls:
            payload = await self._get(url)
            fetched_at = int(self._clock())
            snapshots.append(
                decode_vehicle_positions(
                    payload,
                    feed_id=feed_id,
                    source_url=url,
                    fetched_at=fetched_at,
                    bbox=service.bbox,
                    stale_after_seconds=self.registry.api.stale_after_seconds,
                    future_skew_seconds=self.registry.api.future_skew_seconds,
                )
            )
        merged = merge_snapshots(snapshots)
        if not reconcile:
            return merged

        assert index is not None
        vehicles: list[VehicleObservation] = []
        for observation in merged.vehicles:
            target_date = service_date or service_date_for_timestamp(
                observation.fetched_at, self.registry.timezone
            )
            match = index.match_trip(observation.raw_trip_id, target_date)
            route_id = observation.raw_route_id
            if match.trip_id is not None:
                route_id = index.trips[match.trip_id].get("route_id") or route_id
            vehicles.append(
                observation.model_copy(
                    update={
                        "trip_id": match.trip_id,
                        "route_id": route_id,
                        "trip_match_method": match.method,
                    }
                )
            )
        return merged.model_copy(update={"vehicles": vehicles})

    def load_static_index(self, feed_id: str) -> GTFSIndex:
        service = self.registry.get(feed_id)
        indexes: list[GTFSIndex] = []
        for url in service.static_urls:
            endpoint_id = endpoint_id_from_url(url)
            index = self.cache.load_index(endpoint_id)
            if index is None:
                raise ConfigurationError(
                    f"No cached static schedule for {feed_id} ({endpoint_id}). "
                    "Run refresh_static() first."
                )
            indexes.append(index)
        if not indexes:  # registry validation guarantees at least one static URL
            raise ConfigurationError(f"{feed_id} has no static URLs")  # pragma: no cover
        return merge_static_indexes(indexes)

    async def refresh_static(self, feed_id: str) -> list[dict]:
        """Refresh and validate cached static GTFS for one logical service."""
        service = self.registry.get(feed_id)
        manifests: list[dict] = []
        for url in service.static_urls:
            payload = await self._get(url)
            # Validate before replacing the last known good archive.
            parse_gtfs_zip(payload)
            endpoint_id = endpoint_id_from_url(url)
            manifests.append(
                self.cache.store(
                    endpoint_id,
                    payload,
                    source_url=url,
                    retrieved_at=int(self._clock()),
                )
            )
        return manifests


class TransitClient:
    """Synchronous convenience facade over AsyncTransitClient.

    Each call creates and closes its own async client. For sustained concurrent
    use, prefer AsyncTransitClient and share one instance.
    """

    def __init__(
        self,
        *,
        registry: Registry | None = None,
        cache: GTFSCache | None = None,
        clock: Callable[[], float] = time.time,
        timeout_seconds: float = 20.0,
        client_factory: Callable[..., Any] | None = None,
    ) -> None:
        self.registry = registry or load_registry()
        self.cache = cache or GTFSCache()
        self._clock = clock
        self._timeout = timeout_seconds
        self._factory = client_factory
        self._client = (
            self._factory(registry=self.registry, cache=self.cache, clock=self._clock)
            if self._factory is not None
            else None
        )

    def _run(self, method: str, *args: Any, **kwargs: Any) -> Any:
        import asyncio

        async def runner() -> Any:
            if self._client is not None:
                return await getattr(self._client, method)(*args, **kwargs)
            async with AsyncTransitClient(
                registry=self.registry,
                cache=self.cache,
                clock=self._clock,
                timeout_seconds=self._timeout,
            ) as client:
                return await getattr(client, method)(*args, **kwargs)

        return asyncio.run(runner())

    def get_vehicle_positions(
        self, feed_id: str, *, reconcile: bool = False, service_date: date | None = None
    ) -> FeedSnapshot:
        return self._run(
            "get_vehicle_positions",
            feed_id,
            reconcile=reconcile,
            service_date=service_date,
        )

    def refresh_static(self, feed_id: str) -> list[dict]:
        return self._run("refresh_static", feed_id)

    def load_static_index(self, feed_id: str) -> GTFSIndex:
        if self._client is not None:
            return self._client.load_static_index(feed_id)
        service = self.registry.get(feed_id)
        indexes = []
        for url in service.static_urls:
            index = self.cache.load_index(endpoint_id_from_url(url))
            if index is None:
                raise ConfigurationError(
                    f"No cached static schedule for {feed_id}. Run refresh_static() first."
                )
            indexes.append(index)
        return merge_static_indexes(indexes)

    def close(self) -> None:
        if self._client is not None and hasattr(self._client, "close"):
            self._client.close()
