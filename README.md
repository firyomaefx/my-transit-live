<div align="center">

<img src="docs/assets/logo.svg" width="84" height="84" alt="MyTransit Live logo" />

# MyTransit Live

**Live Malaysian transit data, made usable.**

An open toolkit for live vehicle positions, schedule-aware trip reconciliation and
evidence-first reliability analytics — with a public dashboard that shows its work.

<p>
  <a href="https://transit.duitpoket.fun"><img src="https://img.shields.io/badge/LIVE-transit.duitpoket.fun-13231d?style=for-the-badge&logo=cloudflare&logoColor=c8ef5a" alt="Live site: transit.duitpoket.fun" /></a>
  <a href="https://github.com/firyomaefx/my-transit-live/actions/workflows/ci.yml"><img src="https://github.com/firyomaefx/my-transit-live/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI status" /></a>
  <img src="https://img.shields.io/badge/Python-3.11%2B-3776AB?style=flat-square&logo=python&logoColor=white" alt="Python 3.11+" />
  <img src="https://img.shields.io/badge/Node.js-22%2B-5FA04E?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 22+" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/code-MIT-2f6f4e?style=flat-square" alt="Code licence: MIT" /></a>
  <a href="LICENSE-DATA"><img src="https://img.shields.io/badge/data-CC%20BY%204.0-2f6f4e?style=flat-square" alt="Data licence: CC BY 4.0" /></a>
</p>

[**Open the live board →**](https://transit.duitpoket.fun) &nbsp;·&nbsp;
[Quick start](#quick-start) &nbsp;·&nbsp;
[SDKs](#sdks) &nbsp;·&nbsp;
[Methodology](docs/METHODOLOGY.md) &nbsp;·&nbsp;
[Contributing](CONTRIBUTING.md)

</div>

---

[![MyTransit Live dashboard showing live Rapid Bus KL positions on a MapLibre map](docs/assets/live-board-desktop.png)](https://transit.duitpoket.fun)

<p align="center"><sub><strong>Rapid Bus KL, live on the public dashboard.</strong> Select a service, inspect reported vehicles and freshness, then open the map on demand. No API key, account or backend.</sub></p>

## Why MyTransit Live?

Malaysian public transit data is available, but turning it into something dependable
takes more than drawing markers on a map. Vehicle timestamps can lag, coordinates can
drift, a single logical service can be split across feeds, and a quiet bus is not
automatically a missing bus.

MyTransit Live is a small, auditable toolkit for that reality:

- **One registry, every surface.** A single `config/feeds.json` describes the services,
  endpoints, bounding boxes and thresholds used by both SDKs, the pipeline and the web
  app.
- **Useful data, not just decoded bytes.** Stale, future-dated, anonymous and
  out-of-envelope observations are flagged with reasons. Eligible records can be
  reconciled against the operator's published timetable.
- **Reliability claims with a paper trail.** Punctuality and bunching estimates are
  withheld until the collector has enough coverage and samples. `null` means “we don't
  know yet,” never “zero” or “good.”
- **Zero-friction public access.** The [dashboard](https://transit.duitpoket.fun) is a
  static, privacy-friendly site served from Cloudflare's edge. Your browser talks
  directly to the official open feed for the service you choose.

## What's inside

| Building block | What it gives you |
|---|---|
| **[Python SDK](packages/python)** | Sync and async clients, typed models, rate limiter, protobuf normalization, atomic GTFS cache, calendar-aware trip matching and GeoJSON. |
| **[TypeScript SDK](packages/typescript)** | Strict Zod-validated models, parity-tested decoding and normalization, canonical JSON, GeoJSON, trip matching and an async fetching client. |
| **[Data pipeline](pipeline)** | Serialized GTFS Static refresh, bounded realtime sampling to Parquet, UTM map matching, arrival interpolation and coverage-gated OTP, EWT and ghost-bus candidates. |
| **[Live dashboard](web)** | React + MapLibre GL JS, accessible vehicle roster, live map, data-quality notices and evidence-gated scorecards. Ships as an assets-only Cloudflare Worker. |
| **[Documentation](docs)** | Methodology, data dictionary, operations runbook, pilot notes and measured performance results. |

### Coverage at a glance

The registry covers **14 logical services** on data.gov.my:

- **13 live services** across **14 realtime endpoints** — Translink/MyBAS Seremban is
  merged from two operator endpoints.
- **15 static GTFS endpoints**, including **Rapid Rail KL**, which is schedules-only
  upstream and is never presented as having live vehicle positions.
- Rail and bus coverage across the Klang Valley, Penang, Perlis, Kedah, Perak,
  Kelantan, Terengganu, Negeri Sembilan, Melaka, Johor and Sarawak.

## How it fits together

```mermaid
flowchart LR
    feeds["data.gov.my<br/>GTFS Static + Realtime"] --> sdk["Python & TypeScript SDKs<br/>decode · validate · reconcile"]
    registry["Canonical registry<br/>config/feeds.json"] --> sdk
    registry --> web["Cloudflare dashboard<br/>live map + vehicle roster"]
    sdk --> web
    sdk --> samples["Bounded Parquet samples"]
    samples --> analytics["Coverage-gated analytics<br/>OTP · EWT · ghost candidates"]
    analytics --> data["Durable summaries<br/>JSON · CSV · Parquet"]
    data --> web
```

The browser fetches only the selected service directly from data.gov.my. The pipeline
is deliberately separate: it archives compact, reproducible evidence for historical
analytics instead of pretending a free, rate-limited collector is a continuous
recording service. See [docs/OPERATIONS.md](docs/OPERATIONS.md) for every workflow.

## Project status

| Area | Status |
|---|---|
| **Public dashboard** | **Live** at [transit.duitpoket.fun](https://transit.duitpoket.fun) on Cloudflare Workers Static Assets. Verified with real Rapid Bus KL data. |
| **Python SDK v0.1.0** | Implemented and tested: **25 tests, 97.05% measured coverage**; wheel and source distribution build. Install from this repository; not yet on PyPI. |
| **TypeScript SDK v0.1.0** | Implemented and tested: **49 tests**, including byte-identical canonical output with Python. Build from this repository; not yet on npm. Static ZIP reconciliation is Python-only in v0.1. |
| **Pipeline** | Implemented and tested: **8 offline tests**; one real capture round completed across all 13 live services. A 14-day pilot and threshold calibration are still required before publishing scores. |
| **Published reliability scores** | **Intentionally empty.** The dashboard shows an honest awaiting-evidence state rather than fabricated or statistically unsupported numbers. |
| **Automation** | CI and scheduled workflow definitions are committed. Automatic Cloudflare deploys activate when repository secrets are configured; the optional historical jobs run on GitHub Actions. |

### What “live” means here

| Layer | What is real today | What is not claimed |
|---|---|---|
| Live positions | Operator-reported vehicle positions from data.gov.my, decoded in your browser. | An arrival prediction, a guarantee of vehicle accuracy or uninterrupted uptime. |
| Data quality | Client-side freshness, future-skew and provisional service-envelope checks with visible flags. | That every operator GPS report is clean or that a provisional bbox is an official boundary. |
| Reliability archive | A tested collector and analytics pipeline with explicit coverage and sample gates. | Continuous 30-second recording, a completed 14-day pilot or published operator rankings. |

The public API permits **4 requests per minute**. Respecting that limit means a full
round of 14 realtime endpoints takes about **3.7 minutes**. The dashboard requests
only the chosen service with a minimum 30-second interval; the collector never runs
parallel requests to disguise the limit. Read the [methodology](docs/METHODOLOGY.md)
and [pilot notes](docs/PILOT_NOTES.md) before using any derived number.

## Quick start

Prerequisites: Python **3.11+**, [uv](https://docs.astral.sh/uv/), Node.js **22+** with
npm, and Git. Commands below use the macOS/Linux virtualenv path; on Windows use
`.venv\Scripts\python.exe` instead of `.venv/bin/python`.

### 1 · Run the dashboard locally

```bash
npm --prefix web ci
npm --prefix web run dev
```

Open the local URL printed by Vite. Configure an optional map style with
`VITE_MAP_STYLE_URL`; defaults and deployment settings are documented in
[web/README.md](web/README.md).

### 2 · Install from this repository

```bash
# Python SDK with test and pipeline extras
uv venv .venv
uv pip install --python .venv/bin/python -e "packages/python[dev,pipeline]"

# TypeScript SDK
npm --prefix packages/typescript ci
npm --prefix packages/typescript run build
```

> Packages are not yet published to PyPI or npm. Release workflows are included, but
> owners must configure trusted publishing first.

## SDKs

### Python — fetch, validate and reconcile

```python
from my_transit_live import TransitClient

client = TransitClient()

# Optional: populate the validated static GTFS cache for reconciliation.
client.refresh_static("rapid-bus-kl")

snapshot = client.get_vehicle_positions("rapid-bus-kl", reconcile=True)

for vehicle in snapshot.vehicles:
    if vehicle.is_eligible:
        print(
            vehicle.vehicle_label or vehicle.vehicle_id,
            vehicle.route_id,
            vehicle.lat,
            vehicle.lon,
            vehicle.trip_match_method,
        )
```

`AsyncTransitClient` exposes the async equivalent; share one instance so its request
limiter is shared. `to_geojson(snapshot)` excludes flagged observations by default.
Raw IDs, `quality_flags`, `trip_match_method` and `schema_version` remain available so
downstream users can audit every result. See the [Python package guide](packages/python/README.md).

### TypeScript — strict types, direct fetch or your own transport

```ts
import { TransitClient } from "my-transit-live";

const client = new TransitClient();
const snapshot = await client.getVehiclePositions("rapid-bus-kl");

console.log(`${snapshot.stats.eligible} eligible vehicles`);
```

For custom transports, use the pure functions:

```ts
import { canonicalJson, decodeVehiclePositions, loadRegistry, toGeoJSON } from "my-transit-live";

const service = loadRegistry().get("rapid-bus-kl");
const snapshot = decodeVehiclePositions(payloadBytes, {
  feed_id: service.id,
  source_url: service.realtime_urls[0],
  fetched_at: Math.floor(Date.now() / 1000),
  bbox: service.bbox,
});

const features = toGeoJSON(snapshot); // eligible observations only
const stable = canonicalJson(snapshot); // cross-language golden parity
```

Both SDKs ship the same bundled registry, quality rules and trip-ID normalization.
See the [TypeScript package guide](packages/typescript/README.md) for every export,
the shared fixture contract and the v0.1 reconciliation boundary.

## From data to defensible metrics

The pipeline is intentionally conservative. Its output is only as strong as its
collector coverage, and it records that coverage next to every result.

1. **Refresh schedules safely.** Static GTFS archives are validated, cached per
   endpoint and atomically replaced; a failed refresh keeps the last good copy.
2. **Sample within the budget.** A serialized limiter spaces requests at least 16
   seconds apart. Sessions are bounded and records include per-endpoint outcomes.
3. **Reconcile to the right trip.** Match active trip IDs exactly, then by unique
   documented service-day prefixes. Apply the `Asia/Kuala_Lumpur` service-date rules,
   including GTFS times beyond 24:00. Ambiguous matches are not guessed.
4. **Interpolate only bracketed arrivals.** Project into a local UTM zone, follow
   increasing route shape progress and estimate a stop passage only when consecutive
   observations bracket that stop. Loops and unobserved stops are skipped explicitly.
5. **Publish only after the gate.** Initial provisional thresholds are:
   - **OTP:** ≥ 0.90 collector coverage and ≥ 10 matched arrivals; on-time means an
     arrival from 60 seconds early to 300 seconds late.
   - **EWT:** eligible high-frequency stop/direction groups with ≥ 5 observed headways.
   - **Ghost-bus candidates:** active trips without an eligible trajectory only at
     adequate coverage — a candidate for review, not a confirmed cancellation.

Every insufficient metric is `null`, with the reason recorded. Full definitions,
assumptions, edge cases and open concerns live in **[docs/METHODOLOGY.md](docs/METHODOLOGY.md)**.
Field-level shapes live in **[docs/DATA_DICTIONARY.md](docs/DATA_DICTIONARY.md)**.

### Run the pipeline

```bash
# One complete round of 14 endpoints, serially (~3.7 minutes).
.venv/bin/python -m pipeline.sample_realtime --max-cycles 1 --output captures

# Refresh one schedule (or omit --feed for all endpoints).
.venv/bin/python -m pipeline.fetch_static --feed rapid-bus-kl

# Aggregate a completed service date into summaries and the web scorecard index.
.venv/bin/python -m pipeline.aggregate_daily --date 2026-12-15 --captures captures \
  --output data/daily --web-dir web/public/data
```

For the three scheduled daily collection windows, artifact handling and recovery
procedures, see [docs/OPERATIONS.md](docs/OPERATIONS.md).

## Dashboard and Cloudflare deployment

The production site is **[transit.duitpoket.fun](https://transit.duitpoket.fun)**,
with the Cloudflare-provided fallback
[my-transit-live.ipo-hunter.workers.dev](https://my-transit-live.ipo-hunter.workers.dev).

- **Private by design.** No accounts, ads, application backend or tracker. Live
  vehicle requests go from the browser to the official API for the chosen service.
- **Fast first paint.** The accessible live vehicle roster is the initial view;
  selecting **Map** loads MapLibre on demand. Local Lighthouse: **99 performance,
  100 accessibility, 100 best practices**. The public edge run and its third-party
  influences are reported in [docs/PERFORMANCE.md](docs/PERFORMANCE.md).
- **Honest failure states.** HTTP 429, timeouts, malformed data or a failed map produce
  clear notices and a usable fallback. The app never substitutes sample vehicles for
  a failed live request. Rapid Rail KL shows schedules-only with no realtime request.
- **Reproducible delivery.** [web/cloudflare.config.ts](web/cloudflare.config.ts)
  declares the assets-only Worker and custom domain. The project-local, lockfile-pinned
  `cf` CLI builds and deploys it.

```bash
cf auth whoami                    # confirm the target Cloudflare account
npm --prefix web run deploy:dry   # typecheck + build + validate; no traffic changes
npm --prefix web run deploy       # deploy and apply the custom-domain trigger
```

[deploy-cloudflare.yml](.github/workflows/deploy-cloudflare.yml) runs the same deploy
after relevant `main` pushes and successful daily archive runs once
`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are added as repository secrets.
Without them it exits cleanly with a notice and leaves the current deployment intact.

## Verification

| Suite | What it verifies | Result |
|---|---|---|
| Python SDK | Wire normalization, errors, rate limiting, cache, GTFS calendar/matching, GeoJSON | **25 passed**, **97.05%** coverage |
| TypeScript SDK | Strict models, normalization, async transport/rate limits, canonical parity | **49 passed** |
| Pipeline | Known-distance synthetic trajectories, arrival interpolation, coverage gates and exports | **8 passed** |
| Static dashboard | Base paths, decoding, transport failure/cooldown, Seremban sequencing, scorecard parsing | **54 passed** |

**136 offline tests** run without touching the live API. They include deliberately
malformed, stale, drifting, incomplete and anonymous protobuf records, plus the same
golden fixture consumed by both SDKs. Browser checks against the live service and the
Cloudflare deployment are separate engineering evidence, not a stability guarantee.

<details>
<summary><strong>Run the verification locally</strong></summary>

```bash
# Python SDK
cd packages/python
../../.venv/bin/python -m pytest --cov=my_transit_live --cov-report=term-missing --cov-fail-under=95
cd ../..

# Pipeline
.venv/bin/python -m pytest pipeline/tests -q

# TypeScript SDK
npm --prefix packages/typescript test
npm --prefix packages/typescript run typecheck
npm --prefix packages/typescript run build

# Dashboard
npm --prefix web test
npm --prefix web run build
npm --prefix web run deploy:dry
```

</details>

## Repository map

```text
config/feeds.json          Canonical services, endpoints, bboxes and thresholds
packages/python/           Python distribution, local GTFS cache and reconciliation
packages/typescript/       npm distribution with strict types and golden parity
pipeline/                  Static refresh, sampling, interpolation and daily aggregation
web/                       Vite + React + TypeScript + MapLibre dashboard
tests/fixtures/            Deterministic protobuf fixtures and canonical goldens
docs/                      Methodology, data dictionary, operations and evidence
.github/workflows/         CI, Cloudflare deploy, collection, archive and release
scripts/sync_registry.py   Keeps the packaged and web registry copies byte-identical
```

More reading: [contributor guide](CONTRIBUTING.md) · [security policy](SECURITY.md) ·
[operations runbook](docs/OPERATIONS.md) · [pilot notes](docs/PILOT_NOTES.md) ·
[performance report](docs/PERFORMANCE.md).

## Roadmap and how to help

- **Run and review the 14-day pilot.** Calibrate coverage floors, bbox envelopes and
  high-frequency headway groups before assigning scores to operators.
- **Publish the SDKs.** Configure PyPI and npm trusted publishers, then cut a version tag.
- **Independent collection options.** The current bounded collector runs on GitHub
  Actions. A Cloudflare-native scheduler/storage design can be evaluated, but no
  unsupported uptime claim should ship before it is measured.
- **Deepen coverage.** Refine provisional service envelopes from stop extents and add
  new cities/operators through the registry and issue templates.

Contributions are welcome — from data-quality evidence and bbox improvements to SDK
ergonomics, accessibility and documentation. Read [CONTRIBUTING.md](CONTRIBUTING.md)
and open an issue using the provided templates. Please report security concerns
privately per [SECURITY.md](SECURITY.md).

## Data attribution and licence

Vehicle and timetable data are published by **[data.gov.my](https://data.gov.my)**
under **CC BY 4.0**, with attribution to the Government of Malaysia and the respective
transport operators. MyTransit Live is an independent open-source project and is not
affiliated with or endorsed by data.gov.my, the Government of Malaysia or any operator.

Original code and documentation are licensed under **[MIT](LICENSE)**. Derived data and
documentation incorporating upstream material are provided under
**[CC BY 4.0](LICENSE-DATA)**. See [config/feeds.json](config/feeds.json) for service
metadata and attribution. If you use this project or its data, keep the source credit.
