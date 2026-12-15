"""Daily static GTFS refresher (recommended cron: 20:00 UTC / 04:00 MYT)."""

from __future__ import annotations

import argparse
import asyncio
import time
from collections.abc import Callable

from my_transit_live import AsyncTransitClient, GTFSCache, MyTransitError, Registry, load_registry

from pipeline.common import atomic_write_json, utc_now


async def fetch_static(
    registry: Registry,
    *,
    cache: GTFSCache | None = None,
    only: list[str] | None = None,
    client: AsyncTransitClient | None = None,
) -> dict:
    """Refresh each static endpoint serially through the shared SDK limiter."""
    cache = cache or GTFSCache()
    owned = client is None
    active = client or AsyncTransitClient(registry=registry, cache=cache)
    services = [
        service
        for service in registry.static_services()
        if only is None or service.id in only
    ]
    results: dict[str, dict] = {}
    try:
        for service in services:
            try:
                manifests = await active.refresh_static(service.id)
                results[service.id] = {
                    "status": "ok",
                    "endpoints": len(manifests),
                    "manifests": manifests,
                }
            except Exception as exc:  # report per service; keep refreshing independent feeds
                results[service.id] = {"status": "error", "error": f"{type(exc).__name__}: {exc}"}
    finally:
        if owned:
            await active.aclose()
    return {
        "schema_version": "1.0.0",
        "kind": "static-refresh-report",
        "finished_at": utc_now().isoformat(),
        "services": results,
        "ok": sum(1 for item in results.values() if item["status"] == "ok"),
        "failed": sum(1 for item in results.values() if item["status"] != "ok"),
    }


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--feed", action="append", dest="feeds", help="limit to logical service id")
    parser.add_argument("--report", type=str, default="static-refresh-report.json")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    registry = load_registry()
    report = asyncio.run(fetch_static(registry, only=args.feeds))
    atomic_write_json(__import__("pathlib").Path(args.report), report)
    print(f"static refresh: {report['ok']} ok, {report['failed']} failed")
    return 0 if report["failed"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
