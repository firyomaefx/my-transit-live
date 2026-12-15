"""Aggregate sampled trajectories into coverage-gated daily reliability summaries."""

from __future__ import annotations

import argparse
import json
from collections.abc import Iterable
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

import pyarrow.parquet as pq

from my_transit_live import GTFSCache, Registry, load_registry
from my_transit_live.registry import endpoint_id_from_url

from pipeline.analytics import (
    ScheduleBundle,
    aggregate_daily,
    coverage_from_captures,
    merge_bundles,
    parse_bundle,
    write_daily_outputs,
)
from pipeline.common import MYT


def load_observation_shards(paths: Iterable[Path]) -> list[dict[str, Any]]:
    observations: list[dict[str, Any]] = []
    for path in sorted(paths):
        table = pq.read_table(path)
        observations.extend(table.to_pylist())
    return observations


def load_manifests(captures_dir: Path) -> list[dict[str, Any]]:
    manifests: list[dict[str, Any]] = []
    if not captures_dir.exists():
        return manifests
    for path in sorted(captures_dir.rglob("manifest.json")):
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        if payload.get("kind") == "realtime-sampling-session":
            manifests.append(payload)
    return manifests


def cached_schedule_bundles(registry: Registry, cache: GTFSCache) -> dict[str, ScheduleBundle]:
    bundles: dict[str, ScheduleBundle] = {}
    for service in registry.realtime_services():
        parts: list[ScheduleBundle] = []
        for url in service.static_urls:
            key = endpoint_id_from_url(url)
            payload = cache.load_payload(key)
            if payload is None:
                continue
            try:
                parts.append(parse_bundle(service.id, payload))
            except Exception:
                continue
        if parts:
            bundles[service.id] = merge_bundles(parts)
    return bundles


def run_aggregation(
    registry: Registry,
    *,
    service_date: date,
    captures_dir: Path,
    cache: GTFSCache,
) -> dict[str, Any]:
    manifests = load_manifests(captures_dir)
    captures = [capture for manifest in manifests for capture in manifest.get("captures", [])]
    coverage = coverage_from_captures(registry, service_date, captures)
    observations = load_observation_shards(captures_dir.rglob("*.parquet"))
    bundles = cached_schedule_bundles(registry, cache)
    return aggregate_daily(registry, observations, bundles, service_date, coverage)


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--date", type=str, default=None, help="GTFS service date in Asia/Kuala_Lumpur")
    parser.add_argument("--captures", type=Path, default=Path("captures"))
    parser.add_argument("--output", type=Path, default=Path("data/daily"))
    parser.add_argument("--web-dir", type=Path, default=None)
    parser.add_argument("--cache", type=Path, default=None)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    registry = load_registry()
    service_date = (
        date.fromisoformat(args.date)
        if args.date
        else (datetime.now(tz=MYT).date() - timedelta(days=1))
    )
    cache = GTFSCache(args.cache) if args.cache else GTFSCache()
    result = run_aggregation(
        registry, service_date=service_date, captures_dir=args.captures, cache=cache
    )
    paths = write_daily_outputs(result, args.output, web_dir=args.web_dir)
    print(
        f"{service_date}: {result['published_feeds']} published feeds, "
        f"{result['insufficient_feeds']} with insufficient data; wrote {paths['json']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
