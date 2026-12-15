from __future__ import annotations

import hashlib
from dataclasses import replace

import pytest

from my_transit_live import (
    ConfigurationError,
    FeedDecodeError,
    FeedNotFoundError,
    canonical_json,
    decode_vehicle_positions,
    load_registry,
    match_trip_id,
    to_geojson,
)
from my_transit_live.normalize import merge_snapshots, normalize_trip_key
from my_transit_live.registry import parse_registry
from my_transit_live.errors import StaticFeedUnavailableError

from conftest import FIXTURES, REPO_ROOT


def test_registry_counts_and_endpoints(registry):
    assert len(registry.services) == 14
    assert len(registry.realtime_services()) == 13
    assert len(registry.realtime_endpoints()) == 14
    assert len(registry.static_endpoints()) == 15
    rail = registry.get("rapid-rail-kl")
    assert rail.static_only and not rail.has_realtime
    assert registry.get("rapid-rail-kl").mode == "RAIL"
    assert len(registry.get("mybas-seremban").realtime_urls) == 2
    assert registry.get("mybas-seremban").bbox == (101.3, 2.3, 102.7, 3.2)
    with pytest.raises(FeedNotFoundError):
        registry.get("missing")
    data = registry.to_dict()
    assert len(data["services"]) == 14
    assert len(parser_eq := parse_registry(data).services) == 14
    assert parser_eq[0].id == "ktmb"
    config_bytes = (REPO_ROOT / "config" / "feeds.json").read_bytes()
    bundled = (REPO_ROOT / "packages/python/src/my_transit_live/_bundled_feeds.json")
    assert bundled.is_file()
    assert hashlib.sha256(config_bytes).digest() == hashlib.sha256(bundled.read_bytes()).digest()


def test_registry_rejects_bad_configuration(tmp_path):
    with pytest.raises(ConfigurationError):
        load_registry(tmp_path / "absent.json")
    bad = tmp_path / "bad.json"
    bad.write_text("{not json", encoding="utf-8")
    with pytest.raises(ConfigurationError):
        load_registry(bad)
    with pytest.raises(ConfigurationError):
        parse_registry({"api": {}, "services": []})
    base = load_registry(REPO_ROOT / "config/feeds.json").to_dict()
    base["services"][1]["bbox"] = [101.0, 3.0, 100.0, 4.0]
    with pytest.raises(ConfigurationError):
        parse_registry(base)
    base = load_registry(REPO_ROOT / "config/feeds.json").to_dict()
    base["services"][1]["id"] = base["services"][0]["id"]
    with pytest.raises(ConfigurationError):
        parse_registry(base)


def test_decode_fixture_and_quality_flags(rapid_payload):
    url = "https://api.data.gov.my/gtfs-realtime/vehicle-position/prasarana?category=rapid-bus-kl"
    snapshot = decode_vehicle_positions(
        rapid_payload,
        feed_id="rapid-bus-kl",
        source_url=url,
        fetched_at=1_700_000_101,
        bbox=(101.2, 2.7, 102.0, 3.4),
    )
    assert snapshot.stats.decoded_vehicles == 8
    assert snapshot.stats.emitted_vehicles == 6
    assert snapshot.stats.eligible == 2
    assert snapshot.stats.issue_count == 3
    by_id = {v.vehicle_id: v for v in snapshot.vehicles}
    assert by_id["bus-1"].is_eligible and by_id["bus-1"].bearing == 90.0
    assert by_id["bus-1"].speed == 5.5
    assert by_id["bus-1"].trip_match_method == "not_requested"
    assert by_id["bus-old"].is_stale and not by_id["bus-old"].vehicle_label  # type: ignore[attr-defined]
    assert by_id["bus-drift"].geo_status == "out_of_bounds"
    assert by_id["bus-drift"].is_valid_geo is False
    assert "missing_timestamp" in by_id["bus-nots"].quality_flags
    assert by_id["bus-nots"].is_stale is True
    assert "future_timestamp" in by_id["bus-future"].quality_flags
    anonymous = next(v for v in snapshot.vehicles if v.vehicle_id is None)
    assert anonymous.quality_flags == ["missing_vehicle_id"]
    assert anonymous.is_eligible is True
    codes = [issue.code for issue in snapshot.issues]
    assert codes == ["non_vehicle_entity", "missing_position", "invalid_coordinates"]


def test_canonical_golden_and_geojson(rapid_payload):
    url = "https://api.data.gov.my/gtfs-realtime/vehicle-position/prasarana?category=rapid-bus-kl"
    snapshot = decode_vehicle_positions(
        rapid_payload,
        feed_id="rapid-bus-kl",
        source_url=url,
        fetched_at=1_700_000_101,
        bbox=(101.2, 2.7, 102.0, 3.4),
    )
    expected = (FIXTURES / "rapid-bus-kl.expected.json").read_text(encoding="utf-8")
    assert canonical_json(snapshot) == expected
    assert '"bearing":90' in expected  # integral float normalized for JS parity
    geo = to_geojson(snapshot)
    assert geo["type"] == "FeatureCollection"
    assert geo["metadata"]["eligible_only"] is True
    assert len(geo["features"]) == 2
    first = geo["features"][0]
    assert first["geometry"] == {"type": "Point", "coordinates": [101.686897, 3.139]}
    assert "lat" not in first["properties"] and "lon" not in first["properties"]
    all_geo = to_geojson(snapshot, include_ineligible=True)
    assert len(all_geo["features"]) == 6
    assert canonical_json({"z": 1.0, "a": [0.0, -0.0]}) == '{"a":[0,0],"z":1}'


@pytest.mark.parametrize("bbox", [None, (101.2, 2.7, 102.0, 3.4)])
def test_unknown_bbox_and_boundaries(rapid_payload, bbox):
    snapshot = decode_vehicle_positions(
        rapid_payload,
        feed_id="x",
        source_url="https://example.test/vehicle-position/ktmb",
        fetched_at=1_700_000_101,
        bbox=bbox,
    )
    if bbox is None:
        assert all(v.geo_status == "unknown" and not v.is_valid_geo for v in snapshot.vehicles)
        assert all("unknown_service_bbox" in v.quality_flags for v in snapshot.vehicles)
    else:
        assert snapshot.vehicles[0].is_valid_geo


def test_malformed_feed_is_typed_error():
    with pytest.raises(FeedDecodeError):
        decode_vehicle_positions(
            b"\xff\xff\xff\xff\xff",
            feed_id="x",
            source_url="https://example.test/ktmb",
            fetched_at=1,
        )


def test_trip_matching_and_prefixes():
    active = {
        "weekday_30000001_1000000855_053000_02",
        "weekend_30000001_1000000855_053000_02",
        "23102302_30000001_1000000999_070000_01",
        "daily_OTHER",
    }
    exact = match_trip_id("daily_OTHER", active)
    assert exact.method == "exact" and exact.trip_id == "daily_OTHER"
    assert normalize_trip_key("weekend_abc") == "abc"
    assert normalize_trip_key("daily_abc") == "abc"
    assert normalize_trip_key("20261101_abc") == "abc"
    assert normalize_trip_key("abc") == "abc"
    dup = match_trip_id("30000001_1000000855_053000_02", active)
    assert dup.method == "ambiguous" and dup.trip_id is None and len(dup.candidates) == 2
    one = match_trip_id("30000001_1000000999_070000_01", active)
    assert one.method == "normalized" and one.trip_id == "23102302_30000001_1000000999_070000_01"
    assert match_trip_id("NO_MATCH", active).method == "unmatched"
    assert match_trip_id(None, active).method == "unmatched"
    assert match_trip_id("", active).method == "unmatched"


def test_merge_snapshots_keeps_sources(rapid_payload):
    url_a = "https://api.data.gov.my/gtfs-realtime/vehicle-position/mybas-seremban-a"
    url_b = "https://api.data.gov.my/gtfs-realtime/vehicle-position/mybas-seremban-b"
    snap_a = decode_vehicle_positions(
        rapid_payload, feed_id="mybas-seremban", source_url=url_a, fetched_at=100, bbox=None
    )
    snap_b = decode_vehicle_positions(
        rapid_payload, feed_id="mybas-seremban", source_url=url_b, fetched_at=200, bbox=None
    )
    merged = merge_snapshots([snap_a, snap_b])
    assert merged.fetched_at == 200
    assert {v.endpoint_id for v in merged.vehicles} == {"mybas-seremban-a", "mybas-seremban-b"}
    assert len(merged.vehicles) == 12
    assert merged.stats.decoded_vehicles == 16
    assert merged.stats.issue_count == 6
    assert merge_snapshots([snap_a]) is snap_a
    with pytest.raises(ValueError):
        merge_snapshots([])
