"""Bounded, rate-limited realtime sampling session.

The collector is deliberately best-effort: a single IP may make only four API
requests per minute, so round-robin sampling revisits each endpoint roughly every
3.7 minutes. Output shards are evidence for analysis, not a claim of continuous
30-second coverage.
"""

from __future__ import annotations

import argparse
import asyncio
import gzip
import io
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pyarrow as pa
import pyarrow.parquet as pq

from my_transit_live import AsyncRateLimiter, AsyncTransitClient, Registry, canonical_json, load_registry
from my_transit_live.models import FeedSnapshot

from pipeline.common import atomic_write_bytes, atomic_write_json

OBSERVATION_COLUMNS = [
    "feed_id",
    "endpoint_id",
    "source_url",
    "vehicle_id",
    "vehicle_label",
    "raw_trip_id",
    "raw_route_id",
    "lat",
    "lon",
    "bearing",
    "speed",
    "vehicle_timestamp",
    "fetched_at",
    "feed_timestamp",
    "is_valid_geo",
    "geo_status",
    "is_stale",
    "is_eligible",
    "quality_flags",
]


def snapshot_rows(snapshot: FeedSnapshot) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for vehicle in snapshot.vehicles:
        row = vehicle.model_dump(mode="json")
        row["quality_flags"] = canonical_json(vehicle.quality_flags)
        rows.append({column: row.get(column) for column in OBSERVATION_COLUMNS})
    return rows


def _table(rows: list[dict[str, Any]]) -> pa.Table:
    schema = pa.schema(
        [
            ("feed_id", pa.string()),
            ("endpoint_id", pa.string()),
            ("source_url", pa.string()),
            ("vehicle_id", pa.string()),
            ("vehicle_label", pa.string()),
            ("raw_trip_id", pa.string()),
            ("raw_route_id", pa.string()),
            ("lat", pa.float64()),
            ("lon", pa.float64()),
            ("bearing", pa.float64()),
            ("speed", pa.float64()),
            ("vehicle_timestamp", pa.int64()),
            ("fetched_at", pa.int64()),
            ("feed_timestamp", pa.int64()),
            ("is_valid_geo", pa.bool_()),
            ("geo_status", pa.string()),
            ("is_stale", pa.bool_()),
            ("is_eligible", pa.bool_()),
            ("quality_flags", pa.string()),
        ]
    )
    columns = {
        field.name: [row.get(field.name) for row in rows]
        for field in schema
    }
    return pa.table(columns, schema=schema)


def write_shard(path: Path, rows: list[dict[str, Any]]) -> None:
    buffer = io.BytesIO()
    pq.write_table(_table(rows), buffer, compression="zstd")
    atomic_write_bytes(path, buffer.getvalue())


async def sample_session(
    registry: Registry,
    *,
    output_dir: Path,
    max_cycles: int,
    client: Any,
    clock: Any = time.time,
    sleep: Any = asyncio.sleep,
) -> dict:
    """Run cycles across all realtime services and write shards + manifest."""
    if max_cycles < 1:
        raise ValueError("max_cycles must be at least 1")
    started_at = int(clock())
    session_id = f"session-{datetime.fromtimestamp(started_at, tz=timezone.utc):%Y%m%dT%H%M%SZ}"
    directory = output_dir / session_id
    directory.mkdir(parents=True, exist_ok=True)
    captures: list[dict[str, Any]] = []
    shards: list[str] = []
    for cycle in range(max_cycles):
        rows: list[dict[str, Any]] = []
        for service in registry.realtime_services():
            requested_at = int(clock())
            try:
                snapshot = await client.get_vehicle_positions(service.id)
            except Exception as exc:  # recorded per feed; one failed feed must not end a session
                captures.append(
                    {
                        "cycle": cycle,
                        "feed_id": service.id,
                        "requested_at": requested_at,
                        "status": "error",
                        "error": type(exc).__name__ + ": " + str(exc),
                    }
                )
                continue
            vehicle_rows = snapshot_rows(snapshot)
            rows.extend(vehicle_rows)
            captures.append(
                {
                    "cycle": cycle,
                    "feed_id": service.id,
                    "requested_at": requested_at,
                    "fetched_at": snapshot.fetched_at,
                    "status": "ok",
                    "emitted_vehicles": len(vehicle_rows),
                    "eligible": sum(bool(v.is_eligible) for v in snapshot.vehicles),
                    "issues": snapshot.stats.issue_count,
                }
            )
        shard_path = directory / f"cycle-{cycle:04d}.parquet"
        write_shard(shard_path, rows)
        shards.append(str(shard_path.relative_to(output_dir)).replace("\\", "/"))
    finished_at = int(clock())
    manifest = {
        "schema_version": "1.0.0",
        "kind": "realtime-sampling-session",
        "session_id": session_id,
        "started_at": started_at,
        "finished_at": finished_at,
        "max_cycles": max_cycles,
        "shards": shards,
        "captures": captures,
        "note": "Best-effort sample under the published four-requests-per-minute upstream limit.",
    }
    atomic_write_json(directory / "manifest.json", manifest)
    return manifest


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path("captures"))
    parser.add_argument("--max-cycles", type=int, default=1)
    parser.add_argument("--duration-seconds", type=int, default=0)
    return parser


async def _run(args: argparse.Namespace) -> tuple[dict, Path]:
    registry = load_registry()
    output = args.output
    if args.duration_seconds > 0:
        full_round = registry.api.min_request_interval_seconds * len(registry.realtime_endpoints())
        args.max_cycles = max(1, int(args.duration_seconds // full_round))
    async with AsyncTransitClient(registry=registry) as client:
        manifest = await sample_session(registry, output_dir=output, max_cycles=args.max_cycles, client=client)
    return manifest, output / manifest["session_id"]


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    manifest, directory = asyncio.run(_run(args))
    ok = sum(1 for c in manifest["captures"] if c["status"] == "ok")
    print(f"sampled {ok}/{len(manifest['captures'])} captures into {directory}")
    return 0 if ok > 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
