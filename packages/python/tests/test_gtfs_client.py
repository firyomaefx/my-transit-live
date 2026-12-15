from __future__ import annotations

import asyncio
import io
import zipfile
from datetime import date

import httpx
import pytest

from my_transit_live import (
    AsyncRateLimiter,
    AsyncTransitClient,
    ConfigurationError,
    FeedFetchError,
    FeedNotFoundError,
    GTFSCache,
    StaticFeedUnavailableError,
    TransitClient,
    parse_gtfs_zip,
)

from conftest import make_gtfs_zip

RAPID_URL = "https://api.data.gov.my/gtfs-realtime/vehicle-position/prasarana?category=rapid-bus-kl"


def test_gtfs_active_calendar_exceptions_and_route_fallback():
    archive = make_gtfs_zip(
        stop_times="trip_id,arrival_time,departure_time,stop_id,stop_sequence\nonly_one,08:00:00,08:00:00,S1,1\n",
        calendar_dates="service_id,date,exception_type\nWE,20261215,1\nWD,20261216,2\nSPECIAL,20261217,1\n",
    )
    index = parse_gtfs_zip(archive)
    tuesday = date(2026, 12, 15)
    assert index.active_service_ids(tuesday) == frozenset({"WD", "WE"})
    assert index.active_trip_ids(tuesday) == frozenset(
        {
            "weekday_30000001_1000000855_053000_02",
            "weekend_30000001_1000000855_053000_02",
            "23102302_30000001_1000000999_070000_01",
        }
    )
    assert index.active_service_ids(date(2026, 12, 19)) == frozenset({"WE"})
    assert index.active_service_ids(date(2026, 12, 16)) == frozenset()
    assert "SPECIAL" in index.active_service_ids(date(2026, 12, 17))
    # Both weekday and weekend variants are active on this exceptional Tuesday:
    # the tail is ambiguous and must not be guessed.
    ambiguous = index.match_trip("30000001_1000000855_053000_02", tuesday)
    assert ambiguous.trip_id is None and ambiguous.method == "ambiguous"
    assert len(ambiguous.candidates) == 2
    assert index.match_trip("30000001_1000000855_053000_02", date(2026, 12, 19)).trip_id == "weekend_30000001_1000000855_053000_02"
    assert index.match_trip("30000001_1000000855_053000_02", date(2026, 12, 19)).method == "normalized"
    assert index.match_trip("30000001_1000000855_053000_02", date(2026, 12, 19)).candidates == (
        "weekend_30000001_1000000855_053000_02",
    )
    assert index.has_stop_times("only_one")
    assert not index.has_stop_times("weekday_30000001_1000000855_053000_02")
    route = index.route_metadata("R1")
    assert route is not None and route["route_short_name"] == "1"
    assert index.route_metadata("missing") is None
    assert index.route_metadata(None) is None
    minimal = parse_gtfs_zip(_zip({"routes.txt": "route_id\nR9\n"}))
    assert minimal.trips == {} and minimal.active_trip_ids(tuesday) == frozenset()


def _zip(files: dict[str, str], *, unsafe: bool = False) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name, content in files.items():
            archive.writestr(name, content)
    if unsafe:
        # ZipInfo.writestr writes literal names; an absolute/traversal member is invalid.
        pass
    return buffer.getvalue()


def test_gtfs_rejects_bad_archives_and_unsafe_paths():
    with pytest.raises(ConfigurationError):
        parse_gtfs_zip(b"not-a-zip")
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("../outside.txt", "nope")
    with pytest.raises(ConfigurationError):
        parse_gtfs_zip(buffer.getvalue())


def test_cache_roundtrip_atomic_and_safe(tmp_path):
    cache = GTFSCache(tmp_path)
    payload = make_gtfs_zip()
    assert cache.load_payload("rapid-bus-kl") is None
    assert cache.load_index("rapid-bus-kl") is None
    manifest = cache.store(
        "rapid-bus-kl", payload, source_url="https://example.test/static", retrieved_at=123
    )
    assert manifest["size_bytes"] == len(payload)
    assert cache.load_payload("rapid-bus-kl") == payload
    assert cache.load_manifest("rapid-bus-kl")["sha256"] == manifest["sha256"]
    assert cache.load_index("rapid-bus-kl").route_metadata("R1") is not None
    with pytest.raises(ConfigurationError):
        cache.load_payload("../bad")
    cache.clear("rapid-bus-kl")
    assert cache.load_payload("rapid-bus-kl") is None


async def test_rate_limiter_serializes_and_defers():
    now = [100.0]
    slept: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        slept.append(seconds)
        now[0] += seconds

    limiter = AsyncRateLimiter(16, clock=lambda: now[0], sleep=fake_sleep)
    await limiter.wait()
    await limiter.wait()
    assert slept == [16.0]
    limiter.defer(30)
    await limiter.wait()
    assert slept[-1] == 30.0
    limiter.defer(-1)
    with pytest.raises(ValueError):
        AsyncRateLimiter(-1)


async def test_async_client_fetch_reconcile_seremban(registry, rapid_payload, tmp_path):
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(str(request.url))
        if "/gtfs-static/" in str(request.url):
            return httpx.Response(200, content=make_gtfs_zip())
        return httpx.Response(200, content=rapid_payload)

    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    cache = GTFSCache(tmp_path)
    limiter = AsyncRateLimiter(0)
    async with AsyncTransitClient(
        registry=registry, http_client=http, cache=cache, limiter=limiter, clock=lambda: 1_700_000_101
    ) as client:
        snapshot = await client.get_vehicle_positions("rapid-bus-kl")
        assert snapshot.stats.eligible == 2
        with pytest.raises(StaticFeedUnavailableError):
            await client.get_vehicle_positions("rapid-rail-kl")
        with pytest.raises(FeedNotFoundError):
            await client.get_vehicle_positions("nope")
        with pytest.raises(ConfigurationError):
            await client.get_vehicle_positions("rapid-bus-kl", reconcile=True)

        cache.store(
            "rapid-bus-kl",
            make_gtfs_zip(),
            source_url="https://example.test/static",
            retrieved_at=1,
        )
        reconciled = await client.get_vehicle_positions(
            "rapid-bus-kl", reconcile=True, service_date=date(2026, 12, 15)
        )
        first = reconciled.vehicles[0]
        assert first.trip_match_method == "normalized"
        assert first.trip_id == "weekday_30000001_1000000855_053000_02"
        assert first.route_id == "R1"

        merged = await client.get_vehicle_positions("mybas-seremban")
        assert len(merged.vehicles) == 12
        assert {v.endpoint_id for v in merged.vehicles} == {"mybas-seremban-a", "mybas-seremban-b"}
        assert len(calls) == 4
        assert calls[0] == RAPID_URL

        manifests = await client.refresh_static("mybas-seremban")
        assert len(manifests) == 2
        assert cache.load_payload("mybas-seremban-a") is not None
        assert cache.load_payload("mybas-seremban-b") is not None
        index = client.load_static_index("mybas-seremban")
        assert index.route_metadata("R1") is not None
    await http.aclose()


async def test_http_errors_and_retry_after(registry, rapid_payload, tmp_path):
    attempts = {"n": 0}

    def flaky(request: httpx.Request) -> httpx.Response:
        attempts["n"] += 1
        if attempts["n"] == 1:
            return httpx.Response(429, headers={"Retry-After": "0"})
        return httpx.Response(200, content=rapid_payload)

    async with httpx.AsyncClient(transport=httpx.MockTransport(flaky)) as http:
        client = AsyncTransitClient(
            registry=registry, http_client=http, cache=GTFSCache(tmp_path), limiter=AsyncRateLimiter(0)
        )
        snapshot = await client.get_vehicle_positions("ktmb")
        assert snapshot.feed_id == "ktmb" and attempts["n"] == 2

    def fail(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503)

    async with httpx.AsyncClient(transport=httpx.MockTransport(fail)) as http:
        client = AsyncTransitClient(
            registry=registry, http_client=http, cache=GTFSCache(tmp_path), limiter=AsyncRateLimiter(0)
        )
        with pytest.raises(FeedFetchError) as exc:
            await client.get_vehicle_positions("ktmb")
        assert exc.value.status_code == 503

    def limit(request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, headers={"Retry-After": "0"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(limit)) as http:
        client = AsyncTransitClient(
            registry=registry, http_client=http, cache=GTFSCache(tmp_path), limiter=AsyncRateLimiter(0)
        )
        with pytest.raises(FeedFetchError) as exc:
            await client.get_vehicle_positions("ktmb")
        assert exc.value.status_code == 429


async def test_network_exception_is_wrapped(registry, tmp_path):
    def boom(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("offline", request=request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(boom)) as http:
        client = AsyncTransitClient(
            registry=registry, http_client=http, cache=GTFSCache(tmp_path), limiter=AsyncRateLimiter(0)
        )
        with pytest.raises(FeedFetchError) as exc:
            await client.get_vehicle_positions("ktmb")
        assert "offline" in str(exc.value)


def test_sync_facade_with_fake_async_client(registry, rapid_payload):
    from my_transit_live import decode_vehicle_positions

    snapshot = decode_vehicle_positions(
        rapid_payload,
        feed_id="ktmb",
        source_url="https://example.test/ktmb",
        fetched_at=1_700_000_101,
        bbox=None,
    )

    class FakeAsync:
        async def get_vehicle_positions(self, feed_id, **kwargs):
            assert feed_id == "ktmb" and kwargs["reconcile"] is False
            return snapshot

        async def refresh_static(self, feed_id):
            return [{"feed_id": feed_id}]

    fake = FakeAsync()
    client = TransitClient(registry=registry, client_factory=lambda **_: fake)
    assert client.get_vehicle_positions("ktmb") == snapshot
    assert client.refresh_static("ktmb") == [{"feed_id": "ktmb"}]
    client.close()

    no_index = TransitClient(registry=registry, cache=GTFSCache(".never-created"))
    with pytest.raises(ConfigurationError):
        no_index.load_static_index("rapid-bus-kl")
