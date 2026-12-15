"""Copy the canonical registry into language packages for offline distribution."""

from __future__ import annotations

import argparse
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "config" / "feeds.json"
TARGETS = (
    ROOT / "packages" / "python" / "src" / "my_transit_live" / "_bundled_feeds.json",
    ROOT / "packages" / "typescript" / "config" / "feeds.json",
    ROOT / "web" / "src" / "config" / "feeds.json",
)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="fail if a bundled copy is stale")
    args = parser.parse_args()
    canonical = SOURCE.read_bytes()
    if args.check:
        stale = [target for target in TARGETS if not target.exists() or target.read_bytes() != canonical]
        if stale:
            print("Bundled registry is stale. Run: python scripts/sync_registry.py")
            for target in stale:
                print(f"  {target.relative_to(ROOT)}")
            return 1
        print("Bundled registries match config/feeds.json")
        return 0
    for target in TARGETS:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(canonical)
        print(f"Wrote {target.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
