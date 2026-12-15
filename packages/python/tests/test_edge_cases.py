from __future__ import annotations

import asyncio
import os
from datetime import date
from pathlib import Path

import httpx
import pytest
from google.transit import gtfs_realtime_pb2

from my_transit_live import (
    AsyncRateLimiter,
    AsyncTransitClient,
    ConfigurationError,
    GTFSCache,
    TransitClient,
    canonical_json,
    decode_vehicle_positions,
    load_registry,
)
from my_transit_live.client import _retry_after_seconds
from my_transit_live.gtfs import _atomic_write, default_cache_dir, parse_gtfs_zip, service_date_for_timestamp
from my_transit_live.registry import endpoint_id_from_url
from my_transit_live import Registry

from conftest import REPO_ROOT, make_gtfs_zip


def test_retry_after_parsing_and_endpoint_ids():
    assert _retry_after_seconds(httpx.Response(429)) == 30.0
    assert _retry_after_seconds(httpx.Response(429, headers={"Retry-After": "nonsense"})) == 30.0
    assert _retry_after_seconds(httpx.Response(429, headers={"Retry-After": "7"})) == 7.0
    assert _retry_after_seconds(httpx.Response(429, headers={"Retry-After": "-1"})) == 0.0
    assert endpoint_id_from_url("https://example.test/gtfs-static/ktmb") == "ktmb"
    with pytest.raises(ConfigurationError):
        endpoint_id_from_url("https://example.test")


async def test_default_owned_http_client_closes(registry):
    client = AsyncTransitClient(registry=registry, limiter=AsyncRateLimiter(0), cache=GTFSCache(".never-created"))
    await client.aclose()


async def test_429_retry_waits_and_succeeds_without_real_sleep(registry, rapid_payload, tmp_path, monkeypatch):
    now = [0.0]
    slept: list[float] = []

    async def fake_limiter_sleep(seconds: float) -> None:
        slept.append(seconds)
        now[0] += seconds

    async def fake_asyncio_sleep(seconds: float) -> None:
        now[0] += seconds

    monkeypatch.setattr(asyncio, "sleep", fake_asyncio_sleep)
    attempts = {"n": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        attempts["n"] += 1
        if attempts["n"] == 1:
            return httpx.Response(429, headers={"Retry-After": "2"})
        return httpx.Response(200, content=rapid_payload)

    limiter = AsyncRateLimiter(0, clock=lambda: now[0], sleep=fake_limiter_sleep)
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        client = AsyncTransitClient(
            registry=registry, http_client=http, cache=GTFSCache(tmp_path), limiter=limiter
        )
        snapshot = await client.get_vehicle_positions("rapid-bus-kl")
    assert snapshot.stats.emitted_vehicles == 6
    assert attempts["n"] == 2
    assert now[0] >= 2.0


def test_decode_missing_one_coordinate_and_nonfinite_canonical(rapid_payload):
    feed = gtfs_realtime_pb2.FeedMessage()
    feed.header.gtfs_realtime_version = "2.0"
    entity = feed.entity.add(id="partial")
    entity.vehicle.vehicle.id = "V1"
    entity.vehicle.position.longitude = 101.7
    entity.vehicle.position.latitude = 0.0
    # Explicitly setting only one coordinate is represented by presence bits.
    entity.vehicle.position.ClearField("latitude")
    snapshot = decode_vehicle_positions(
        feed.SerializePartialToString(),
        feed_id="ktmb",
        source_url="https://example.test/vehicle-position/ktmb",
        fetched_at=1,
    )
    assert snapshot.stats.emitted_vehicles == 0
    assert snapshot.issues[0].code == "missing_position"
    with pytest.raises(ValueError):
        canonical_json({"x": float("nan")})
    with pytest.raises(ValueError):
        canonical_json({"x": float("inf")})


def test_gtfs_calendar_ignores_blank_and_bad_rows(monkeypatch):
    archive = make_gtfs_zip(
        calendar=(
            "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n"
            ",1,1,1,1,1,1,1,20261201,20261231\n"
            "BAD,1,1,1,1,1,1,1,not-a-date,20261231\n"
            "OK,1,1,1,1,1,1,1,20261201,20261231\n"
        )
    )
    index = parse_gtfs_zip(archive)
    assert index.active_service_ids(date(2026, 12, 15)) == frozenset({"OK"})
    assert service_date_for_timestamp(1_700_000_000).isoformat() == "2023-11-15"
    monkeypatch.setenv("MY_TRANSIT_LIVE_CACHE", "relative-cache")
    assert default_cache_dir() == Path("relative-cache")
    monkeypatch.delenv("MY_TRANSIT_LIVE_CACHE")
    assert default_cache_dir().name == "my-transit-live"
    monkeypatch.setenv("MY_TRANSIT_LIVE_CONFIG", str(REPO_ROOT / "config/feeds.json"))
    assert len(load_registry().services) == 14


def test_atomic_write_cleans_temporary_file(tmp_path, monkeypatch):
    def fail_replace(source, target):
        raise OSError("simulated write failure")

    monkeypatch.setattr(os, "replace", fail_replace)
    target = tmp_path / "nested" / "file.bin"
    with pytest.raises(OSError):
        _atomic_write(target, b"payload")
    assert target.parent.is_dir()
    assert list(target.parent.iterdir()) == []


def test_sync_client_real_wrapper_against_mock_transport(registry, rapid_payload, tmp_path, monkeypatch):
    original = httpx.AsyncClient

    def handler(request: httpx.Request) -> httpx.Response:
        if "/gtfs-static/" in str(request.url):
            return httpx.Response(200, content=make_gtfs_zip())
        return httpx.Response(200, content=rapid_payload)

    def factory(**kwargs):
        return original(transport=httpx.MockTransport(handler), timeout=kwargs.get("timeout"))

    monkeypatch.setattr(httpx, "AsyncClient", factory)
    cache = GTFSCache(tmp_path)
    client = TransitClient(registry=registry, cache=cache, clock=lambda: 1_700_000_101)
    snapshot = client.get_vehicle_positions("rapid-bus-kl")
    assert snapshot.stats.emitted_vehicles == 6
    manifests = client.refresh_static("rapid-bus-kl")
    assert manifests[0]["feed_id"] if "feed_id" in manifests[0] else manifests[0]["source_url"]
    index = client.load_static_index("rapid-bus-kl")
    assert index.route_metadata("R1") is not None
    no_index = TransitClient(registry=registry, cache=GTFSCache(tmp_path / "empty"), clock=lambda: 1)
    with pytest.raises(ConfigurationError):
        no_index.load_static_index("rapid-bus-kl")
    client.close()
    no_index.close()


def test_sync_fake_client_methods_are_used(registry, rapid_payload):
    snapshot = decode_vehicle_positions(
        rapid_payload,
        feed_id="ktmb",
        source_url="https://example.test/ktmb",
        fetched_at=1,
        bbox=None,
    )

    class FakeAsync:
        closed = False

        async def get_vehicle_positions(self, feed_id, **kwargs):
            return snapshot

        async def refresh_static(self, feed_id):
            return []

        def load_static_index(self, feed_id):
            return "fake-index"

        def close(self):
            self.closed = True

    fake = FakeAsync()
    client = TransitClient(registry=registry, client_factory=lambda **_: fake)
    assert client.load_static_index("ktmb") == "fake-index"
    client.close()
    assert fake.closed
