from __future__ import annotations

import io
import zipfile
from pathlib import Path

import pytest

from my_transit_live import Registry, load_registry

REPO_ROOT = Path(__file__).resolve().parents[3]
FIXTURES = REPO_ROOT / "tests" / "fixtures"


@pytest.fixture(scope="session")
def registry() -> Registry:
    return load_registry(REPO_ROOT / "config" / "feeds.json")


@pytest.fixture
def rapid_payload() -> bytes:
    return (FIXTURES / "rapid-bus-kl.vehicle.pb").read_bytes()


def make_gtfs_zip(
    *,
    trips: str | None = None,
    routes: str | None = None,
    calendar: str | None = None,
    calendar_dates: str | None = None,
    stop_times: str | None = None,
    extra: dict[str, str] | None = None,
) -> bytes:
    files = {
        "trips.txt": trips
        or "route_id,service_id,trip_id,shape_id\n"
        "R1,WD,weekday_30000001_1000000855_053000_02,S1\n"
        "R1,WE,weekend_30000001_1000000855_053000_02,S1\n"
        "R2,WD,23102302_30000001_1000000999_070000_01,S1\n",
        "routes.txt": routes or "route_id,route_short_name,route_long_name\nR1,1,One\nR2,2,Two\n",
        "calendar.txt": calendar
        or "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n"
        "WD,1,1,1,1,1,0,0,20261101,20261231\n"
        "WE,0,0,0,0,0,1,1,20261101,20261231\n",
        "calendar_dates.txt": calendar_dates or "service_id,date,exception_type\n",
        "stop_times.txt": stop_times or "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n",
    }
    if stop_times == "":
        del files["stop_times.txt"]
    if extra:
        files.update(extra)
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, content in files.items():
            archive.writestr(name, content)
    return buffer.getvalue()
