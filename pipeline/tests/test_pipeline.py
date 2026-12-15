from __future__ import annotations

import io
import json
import zipfile
from dataclasses import replace
from datetime import date, datetime, timedelta
from pathlib import Path

import pyarrow.parquet as pq
import pytest
from pyproj import Transformer
from shapely.geometry import LineString

from my_transit_live import GTFSCache, decode_vehicle_positions, load_registry
from pipeline.aggregate_daily import cached_schedule_bundles, load_observation_shards
from pipeline.analytics import (
    aggregate_daily,
    coverage_from_captures,
    excess_wait_time,
    extract_arrivals,
    parse_bundle,
    write_daily_outputs,
)
from pipeline.common import MYT
from pipeline.fetch_static import fetch_static
from pipeline.sample_realtime import sample_session

REPO_ROOT = Path(__file__).resolve().parents[2]
SERVICE_DATE = date(2026, 12, 15)
FEED = "rapid-bus-kl"


def _synthetic_schedule():
    """A straight 5 km line; stops at 1100/2100/3100 m, traversed at 10 m/s."""
    to_utm = Transformer.from_crs(4326, 32647, always_xy=True)
    to_wgs = Transformer.from_crs(32647, 4326, always_xy=True)
    east, north = to_utm.transform(101.69, 3.14)
    line = LineString([(east + distance, north) for distance in range(0, 5001, 500)])

    def lonlat(progress: float) -> tuple[float, float]:
        lon, lat = to_wgs.transform(*line.interpolate(progress).coords[0])
        return round(lon, 8), round(lat, 8)

    shape_rows = ["shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence"]
    for index, progress in enumerate(range(0, 5001, 500), start=1):
        lon, lat = lonlat(float(progress))
        shape_rows.append(f"SH1,{lat},{lon},{index}")
    stops = {name: lonlat(progress) for name, progress in [("S1", 1100), ("S2", 2100), ("S3", 3100)]}
    stop_rows = ["stop_id,stop_name,stop_lat,stop_lon"]
    for name, (lon, lat) in stops.items():
        stop_rows.append(f"{name},{name},{lat},{lon}")
    trips = ["route_id,service_id,trip_id,shape_id,direction_id"]
    for trip in ["T1", "T2"]:
        trips.append(f"R1,DAILY,{trip},SH1,0")
    stop_times = ["trip_id,arrival_time,departure_time,stop_id,stop_sequence"]
    schedule = {
        "S1": ("08:00:10", "08:00:10"),
        "S2": ("08:02:10", "08:02:10"),  # observed 08:01:50: 20 s early, still within -60 s
        "S3": ("08:02:30", "08:02:30"),  # observed 08:03:30: 60 s late
    }
    for trip in ["T1", "T2"]:
        for sequence, (stop, (arrival, departure)) in enumerate(schedule.items(), start=1):
            stop_times.append(f"{trip},{arrival},{departure},{stop},{sequence}")
    files = {
        "shapes.txt": "\n".join(shape_rows) + "\n",
        "stops.txt": "\n".join(stop_rows) + "\n",
        "trips.txt": "\n".join(trips) + "\n",
        "stop_times.txt": "\n".join(stop_times) + "\n",
        "routes.txt": "route_id,route_short_name,route_long_name\nR1,1,Synthetic\n",
        "calendar.txt": "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nDAILY,1,1,1,1,1,1,1,20261201,20261231\n",
        "calendar_dates.txt": "service_id,date,exception_type\n",
    }
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, content in files.items():
            archive.writestr(name, content)
    return buffer.getvalue(), lonlat


def _observations(lonlat):
    rows = []
    base = datetime(2026, 12, 15, 8, 0, 0, tzinfo=MYT)
    for offset in range(-60, 241, 30):
        timestamp = int((base + timedelta(seconds=offset)).timestamp())
        lon, lat = lonlat(1000 + 10 * offset)
        rows.append(
            {
                "feed_id": FEED,
                "endpoint_id": FEED,
                "source_url": "https://example.test/rapid-bus-kl",
                "vehicle_id": "V1",
                "vehicle_label": "Synthetic 1",
                "raw_trip_id": "T1",
                "raw_route_id": "R1",
                "lat": lat,
                "lon": lon,
                "bearing": 90.0,
                "speed": 10.0,
                "vehicle_timestamp": timestamp,
                "fetched_at": timestamp + 5,
                "feed_timestamp": timestamp,
                "is_valid_geo": True,
                "geo_status": "valid",
                "is_stale": False,
                "is_eligible": True,
                "quality_flags": "[]",
            }
        )
    return rows


@pytest.fixture(scope="module")
def synthetic():
    payload, lonlat = _synthetic_schedule()
    bundle = parse_bundle(FEED, payload)
    return payload, lonlat, bundle


def test_parse_bundle_and_partial_stop_times(synthetic):
    _, _, bundle = synthetic
    assert bundle.feed_id == FEED
    assert len(bundle.stops) == 3 and len(bundle.stop_times["T1"]) == 3
    assert bundle.index.trips["T1"]["shape_id"] == "SH1"
    assert bundle.directions["T1"] == "0"
    assert len(bundle.shapes["SH1"]) == 11
    partial_payload = _partial_zip_without_stop_times()
    partial = parse_bundle("ktmb", partial_payload)
    assert partial.index.route_metadata("R9") is not None
    assert partial.stop_times == {}


def _partial_zip_without_stop_times() -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("routes.txt", "route_id,route_long_name\nR9,Route with missing stop_times\n")
        archive.writestr("trips.txt", "route_id,service_id,trip_id,shape_id\nR9,WD,T9,SH9\n")
        archive.writestr(
            "calendar.txt",
            "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nWD,1,1,1,1,1,1,1,20261201,20261231\n",
        )
    return buffer.getvalue()


def test_excess_wait_formula_and_input_validation():
    assert excess_wait_time([5.0, 10.0], 8.0) == pytest.approx(0.1666666667)
    assert excess_wait_time([10.0, 10.0], 10.0) == pytest.approx(0.0)
    with pytest.raises(ValueError):
        excess_wait_time([], 10)
    with pytest.raises(ValueError):
        excess_wait_time([10], 0)
    with pytest.raises(ValueError):
        excess_wait_time([-1], 5)


def test_interpolated_arrivals_and_otp_ghost(synthetic):
    _, lonlat, bundle = synthetic
    rows = _observations(lonlat)
    arrivals, diagnostics = extract_arrivals(rows, bundle, SERVICE_DATE)
    assert len(arrivals) == 3
    assert diagnostics["eligible_observations"] == 11
    delays = {a.stop_id: a.delay_seconds for a in arrivals}
    assert delays["S1"] == pytest.approx(0.0, abs=0.5)
    assert delays["S2"] == pytest.approx(-20.0, abs=0.5)
    assert delays["S3"] == pytest.approx(60.0, abs=0.5)
    assert all(a.interpolated for a in arrivals)
    assert bundle.index.match_trip("T1", SERVICE_DATE).method == "exact"
    # T2 is active but never observed: ghost candidate only when coverage is adequate.
    registry = load_registry(REPO_ROOT / "config/feeds.json")
    api = replace(registry.api, minimum_matched_arrivals=1, minimum_ewt_headways=1)
    result = aggregate_daily(
        registry, rows, {FEED: bundle}, SERVICE_DATE, {FEED: 1.0}, api=api
    )
    feed = result["feeds"][FEED]
    assert feed["publication_status"] == "published"
    assert feed["scheduled_trips"] == 2
    assert feed["observed_trips"] == 1
    assert feed["ghost_candidates"] == 1
    assert feed["ghost_rate_percent"] == pytest.approx(50.0)
    assert feed["matched_arrivals"] == 3
    assert feed["on_time_arrivals"] == 3
    assert feed["otp_percent"] == pytest.approx(100.0)
    route = feed["routes"]["R1"]
    assert route["otp_percent"] == pytest.approx(100.0)
    assert route["ghost_rate_percent"] == pytest.approx(50.0)
    assert route["ewt_minutes"] is None
    assert len(result["routes"]) == 1
    assert result["published_feeds"] == 1

    suppressed = aggregate_daily(
        registry, rows, {FEED: bundle}, SERVICE_DATE, {FEED: 0.2}, api=api
    )
    low = suppressed["feeds"][FEED]
    assert low["coverage_adequate"] is False
    assert low["publication_status"] == "insufficient_data"
    assert low["otp_percent"] is None and low["ghost_rate_percent"] is None
    assert low["routes"]["R1"]["otp_percent"] is None
    assert low["routes"]["R1"]["ghost_candidates"] is None

    empty = aggregate_daily(registry, [], {FEED: bundle}, SERVICE_DATE, {FEED: 1.0}, api=api)
    assert empty["feeds"][FEED]["matched_arrivals"] == 0
    assert empty["feeds"][FEED]["otp_percent"] is None
    assert empty["feeds"][FEED]["ghost_rate_percent"] == pytest.approx(100.0)


def test_observation_filter_rejects_ineligible_and_wrong_date(synthetic):
    _, lonlat, bundle = synthetic
    rows = _observations(lonlat)
    assert len(extract_arrivals(rows, bundle, date(2026, 12, 16))[0]) == 0
    rows[3]["is_eligible"] = False
    arrivals, _ = extract_arrivals(rows, bundle, SERVICE_DATE)
    assert len(arrivals) == 3
    rows[4]["raw_trip_id"] = "NO_SUCH_TRIP"
    arrivals, diagnostics = extract_arrivals(rows, bundle, SERVICE_DATE)
    assert diagnostics["unmatched_observations"] >= 1


def test_coverage_and_output_files(synthetic, tmp_path):
    _, lonlat, bundle = synthetic
    registry = load_registry(REPO_ROOT / "config/feeds.json")
    capture = {"feed_id": FEED, "status": "ok", "requested_at": int(datetime(2026, 12, 15, 12, 0, tzinfo=MYT).timestamp())}
    coverage = coverage_from_captures(registry, SERVICE_DATE, [capture] * 300 + [{"status": "error"}])
    assert coverage[FEED] == 1.0
    assert coverage["ktmb"] == 0.0
    result = aggregate_daily(
        registry,
        _observations(lonlat),
        {FEED: bundle},
        SERVICE_DATE,
        {FEED: 1.0},
        api=replace(registry.api, minimum_matched_arrivals=1),
    )
    web = tmp_path / "web"
    paths = write_daily_outputs(result, tmp_path / "daily", web_dir=web)
    assert paths["json"].name == "2026-12-15_summary.json"
    assert paths["csv"].name == "2026-12-15_summary.csv"
    assert paths["parquet"].name == "2026-12-15_summary.parquet"
    assert pq.read_table(paths["parquet"]).num_rows == 1
    assert "rapid-bus-kl" in paths["csv"].read_text(encoding="utf-8")
    index = json.loads((web / "index.json").read_text(encoding="utf-8"))
    assert index["latest"] == "2026-12-15"
    assert index["status"] == "available" and index["kind"] == "reliability-index"
    assert index["services"][0]["id"] == FEED
    assert index["services"][0]["status"] == "measured"
    metric_ids = {m["id"] for m in index["services"][0]["metrics"]}
    assert {"otp_percent", "ghost_rate_percent"} <= metric_ids
    assert (web / "daily-2026-12-15.json").is_file()
    # A rerun for an earlier date must not drop later published days from the index.
    later = dict(result, service_date="2026-12-16")
    write_daily_outputs(later, tmp_path / "daily", web_dir=web)
    index = json.loads((web / "index.json").read_text(encoding="utf-8"))
    assert index["days"] == ["2026-12-15", "2026-12-16"] and index["latest"] == "2026-12-16"
    # Insufficient evidence is represented as a reason with zero metrics, never zeros as scores.
    from pipeline.analytics import build_scorecard_index

    insufficient = aggregate_daily(
        registry, [], {FEED: bundle}, SERVICE_DATE, {FEED: 0.1}, api=replace(registry.api, minimum_matched_arrivals=1)
    )
    withheld = build_scorecard_index(insufficient, [SERVICE_DATE.isoformat()])
    assert withheld["status"] == "insufficient"
    assert withheld["services"][0]["status"] == "insufficient"
    assert withheld["services"][0]["metrics"] == []
    assert "below" in withheld["services"][0]["reason"]


async def test_sampling_session_writes_parquet_manifest_and_continues_on_error(tmp_path, rapid_payload):
    registry = load_registry(REPO_ROOT / "config/feeds.json")
    snapshot = decode_vehicle_positions(
        rapid_payload,
        feed_id=FEED,
        source_url="https://example.test/rapid-bus-kl",
        fetched_at=1_700_000_101,
        bbox=(101.2, 2.7, 102.0, 3.4),
    )

    class FakeClient:
        async def get_vehicle_positions(self, feed_id):
            if feed_id == "ktmb":
                raise RuntimeError("temporary upstream failure")
            return snapshot.model_copy(update={"feed_id": feed_id})

    manifest = await sample_session(registry, output_dir=tmp_path, max_cycles=2, client=FakeClient())
    assert len(manifest["shards"]) == 2
    assert len(manifest["captures"]) == 26
    assert sum(c["status"] == "error" for c in manifest["captures"]) == 2
    rows = load_observation_shards((tmp_path / manifest["session_id"]).glob("*.parquet"))
    assert len(rows) == 144
    assert rows[0]["quality_flags"].startswith("[")
    assert pq.read_table(tmp_path / manifest["session_id"] / "cycle-0000.parquet").num_rows == 72
    saved = json.loads((tmp_path / manifest["session_id"] / "manifest.json").read_text())
    assert saved["kind"] == "realtime-sampling-session"


async def test_fetch_static_reports_success_and_failure():
    registry = load_registry(REPO_ROOT / "config/feeds.json")

    class FakeClient:
        async def refresh_static(self, feed_id):
            if feed_id == "ktmb":
                raise RuntimeError("bad zip")
            return [{"feed_id": feed_id}]

        async def aclose(self):
            pass

    report = await fetch_static(registry, client=FakeClient(), only=["ktmb", "rapid-bus-kl"])
    # A failed static feed is reported explicitly and does not hide another feed's success.
    assert report["services"]["ktmb"]["status"] == "error"
    assert report["services"]["rapid-bus-kl"]["status"] == "ok"
    assert report["ok"] == 1 and report["failed"] == 1


def test_cached_bundles_reads_archive_by_endpoint_id(synthetic, tmp_path):
    payload, _, _ = synthetic
    registry = load_registry(REPO_ROOT / "config/feeds.json")
    cache = GTFSCache(tmp_path)
    cache.store(FEED, payload, source_url="https://example.test/static", retrieved_at=1)
    bundles = cached_schedule_bundles(registry, cache)
    assert set(bundles) == {FEED}
    assert bundles[FEED].stops["S1"]
