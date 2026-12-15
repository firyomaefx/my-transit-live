"""Shared repository paths, dates, and atomic file helpers for pipeline commands."""

from __future__ import annotations

import json
import os
import tempfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

REPO_ROOT = Path(__file__).resolve().parents[1]
MYT = ZoneInfo("Asia/Kuala_Lumpur")
UTC = timezone.utc
OPERATING_START = (6, 0)
OPERATING_END = (23, 30)


def utc_now() -> datetime:
    return datetime.now(tz=UTC)


def iso_utc(timestamp: int | float) -> str:
    return datetime.fromtimestamp(timestamp, tz=UTC).isoformat().replace("+00:00", "Z")


def malaysia_date(timestamp: int) -> date:
    return datetime.fromtimestamp(timestamp, tz=MYT).date()


def operating_window_seconds(service_date: date) -> int:
    start = datetime.combine(service_date, datetime.min.time(), tzinfo=MYT) + timedelta(
        hours=OPERATING_START[0], minutes=OPERATING_START[1]
    )
    end = datetime.combine(service_date, datetime.min.time(), tzinfo=MYT) + timedelta(
        hours=OPERATING_END[0], minutes=OPERATING_END[1]
    )
    return int((end - start).total_seconds())


def atomic_write_bytes(target: Path, data: bytes) -> None:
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


def atomic_write_json(target: Path, payload: object) -> None:
    text = json.dumps(payload, indent=2, sort_keys=True, ensure_ascii=False) + "\n"
    atomic_write_bytes(target, text.encode("utf-8"))
