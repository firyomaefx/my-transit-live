# my-transit-live

**Live Malaysian bus and train data, made usable.** Open-source SDKs, a transparent
punctuality archive and a static live map built from
[data.gov.my](https://developer.data.gov.my/realtime-api/gtfs-realtime).

![my-transit-live dashboard showing live Rapid Bus KL positions on a MapLibre map](docs/assets/live-board-desktop.png)

**Public deployment:** [https://transit.duitpoket.fun](https://transit.duitpoket.fun)
serves the production build from **Cloudflare Workers Static Assets**. The
Cloudflare-provided fallback is
[my-transit-live.ipo-hunter.workers.dev](https://my-transit-live.ipo-hunter.workers.dev).
There is no paid add-on or Cloudflare API key in the browser.

> **What is measured, and what is not.** The map fetches current vehicle positions
> directly from data.gov.my. The archive is a rate-limited **sample**, not continuous
> 30-second recording. An observation gap is not a missing bus. Reliability scores
> are withheld as `insufficient_data` until collector coverage and sample thresholds
> pass. The public API allows four requests per minute, so 14 feeds around the clock
> at 30-second intervals cannot be done on one free GitHub runner. Read the
> [methodology](docs/METHODOLOGY.md) before using a number.

## What is in the repository

| Surface | Location | What it does |
|---|---|---|
| Python SDK | [packages/python](packages/python) | Async/sync client, defensive protobuf decoding, stale/drift flags, atomic GTFS cache, calendar-aware trip reconciliation, GeoJSON |
| TypeScript SDK | [packages/typescript](packages/typescript) | Strict Zod-validated wire models, decoding, quality flags, canonical JSON/GeoJSON, trip matching and an async fetching client with cross-language golden parity |
| Data pipeline | [pipeline](pipeline) | Serialized static refresh, bounded realtime sampling to Parquet, UTM map-matching arrival interpolation, coverage-gated OTP/EWT/ghost candidates, JSON/CSV/Parquet summaries |
| Static dashboard | [web](web) | React + MapLibre live positions, point list fallback, data-quality notices and published scorecards; no backend or accounts |
| Canonical registry | [config/feeds.json](config/feeds.json) | 14 logical services: 13 realtime services across **14 realtime endpoints** (Seremban A+B), plus **one static-only** Rapid Rail service. 15 static endpoints. |
| Deployment and governance | [web/cloudflare.config.ts](web/cloudflare.config.ts), [.github/workflows](.github/workflows) | Assets-only Cloudflare Worker configured through the typed `cf` CLI; CI, scheduled data jobs and tag-based trusted publishing |

```
data.gov.my GTFS Static ──daily 04:00 MYT──► validated schedule cache
                                                      │
data.gov.my GTFS-RT ──rate-limited 16 s gaps──► SDKs: decode → quality flags → reconcile
       │                                              │
       │ selected feed, browser direct               ▼
       ▼                                      Parquet sample shards
  MapLibre map                                coverage gate → OTP / EWT / ghost candidates
                                                    │
                                                    ▼
                         data branch: compact JSON / CSV / Parquet → Cloudflare build
                                                    │
                                                    ▼
                          Workers Static Assets → transit.duitpoket.fun
```

## Try it locally

Prerequisites: Python 3.11+ with [uv](https://docs.astral.sh/uv/), Node.js 22+, npm,
and Git. On Windows the virtualenv executable is `.venv\Scripts\python.exe`; on
macOS/Linux use `.venv/bin/python`.

### Dashboard

```bash
npm --prefix web ci
npm --prefix web run dev
```

The development server prints its local URL. The map calls the selected upstream
feed directly in the browser. Only one refresh loop runs; consecutive refreshes are
at least 30 seconds apart. Live positions require an internet connection and the
upstream service to allow cross-origin GET requests (it did at implementation time).
If the map style or upstream fails, the vehicle list remains usable.

The default keyless map style can be changed with `VITE_MAP_STYLE_URL`; see
[web/.env.example](web/.env.example). A third-party style is not hosted by this project and
its availability is outside this project's control.

Deploy the built dashboard as Cloudflare Workers Static Assets with the typed
`cf` configuration in [web/cloudflare.config.ts](web/cloudflare.config.ts):

```bash
cf auth whoami                         # confirm the target Cloudflare account
npm --prefix web run deploy:dry        # typecheck, build and validate without traffic changes
npm --prefix web run deploy            # build and upload assets-only Worker + custom domain trigger
```

`npm run deploy` uses the project-local, lockfile-pinned `cf` CLI. The config
names Worker `my-transit-live`, sets the `transit.duitpoket.fun` custom domain and
the `workers.dev` fallback, and intentionally declares no Worker entrypoint: the
built files are uploaded as static assets. The public site reached the current
live feed and its empty, explicitly unmeasured scorecard in browser verification.
For unattended deployment, set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`
from repository secrets; see [docs/OPERATIONS.md](docs/OPERATIONS.md).

### Python SDK

```bash
uv venv .venv
uv pip install --python .venv/Scripts/python.exe -e "packages/python[dev,pipeline]"
.venv/Scripts/python.exe -c "from my_transit_live import TransitClient; s=TransitClient().get_vehicle_positions('rapid-bus-kl'); print(len(s.vehicles), s.stats.eligible)"
```

```python
from my_transit_live import TransitClient

client = TransitClient()
snapshot = client.get_vehicle_positions("rapid-bus-kl", reconcile=True)
for vehicle in snapshot.vehicles:
    if vehicle.is_eligible:
        print(vehicle.vehicle_label, vehicle.route_id, vehicle.lat, vehicle.lon)
```

`refresh_static(feed_id)` populates the local cache before `reconcile=True`.
`AsyncTransitClient` is the async equivalent; share one instance so its request
limiter is shared. `to_geojson(snapshot)` excludes flagged observations by default.
`schema_version`, `quality_flags`, `trip_match_method` and raw IDs are preserved so
a consumer can audit a result instead of trusting a boolean.

The wheel bundles the same registry as [config/feeds.json](config/feeds.json) for
use outside a checkout. Build with `python -m build packages/python --outdir dist-python`.
The distribution is release-ready; it is not described as already published here.

### TypeScript SDK

```bash
npm --prefix packages/typescript ci
npm --prefix packages/typescript run build
```

```ts
import { canonicalJson, decodeVehiclePositions, loadRegistry, toGeoJSON } from "my-transit-live";

const registry = loadRegistry();
const service = registry.get("rapid-bus-kl");
const snapshot = decodeVehiclePositions(payloadBytes, {
  feed_id: service.id,
  source_url: service.realtime_urls[0],
  fetched_at: Math.floor(Date.now() / 1000),
  bbox: service.bbox,
});
console.log(snapshot.stats.eligible, toGeoJSON(snapshot), canonicalJson(snapshot));
```

The TypeScript package exports strict models and parity-tested decoding plus async
fetching (see its [README](packages/typescript/README.md) for the exact client
options). Python and TypeScript are tested against the same committed protobuf and
canonical JSON. Golden files are fixed evidence, not updated automatically.
The TypeScript client fetches, rate-limits, merges Seremban and decodes feeds;
local static-GTFS ZIP caching and `reconcile: true` are implemented in Python only
in v0.1.0 (the TypeScript option throws a documented `ConfigurationError`).

### Sampling and daily data

```bash
# One HTTP round: 14 realtime endpoints, ≥16 s apart (~3.5 min under the rate limit).
.venv/Scripts/python.exe -m pipeline.sample_realtime --max-cycles 1 --output captures

# Refresh one or all static archives; preserves last validated archive per endpoint.
.venv/Scripts/python.exe -m pipeline.fetch_static --feed rapid-bus-kl --report static-refresh-report.json

# Aggregate a service date from downloaded shards and cached schedules.
.venv/Scripts/python.exe -m pipeline.aggregate_daily --date 2026-12-15 --captures captures --output data/daily --web-dir web/public/data
```

The cron jobs use a full bounded session: three windows starting at 22:00, 04:00
and 10:00 UTC. Each session stops before GitHub's six-hour job limit. Queued start
times create real gaps and lower coverage. Recent shards are workflow artifacts;
only compact summaries are durable on the orphan `data` branch. See the
[operations runbook](docs/OPERATIONS.md).

## Reliability rules at a glance

- **Eligible** means coordinates inside the provisional service envelope, a GPS
  timestamp no more than 120 seconds old, and no future skew above 60 seconds.
  Missing timestamps are conservatively stale; out-of-bounds E028 drift and stale
  depot pings never enter arrival math.
- **Trip reconciliation** tries exact active IDs, then unique documented
  weekday/weekend/daily/eight-digit prefix tails. Ambiguous tails are not guessed.
  GTFS times beyond 24:00 belong to the prior service day in `Asia/Kuala_Lumpur`.
- **Arrival interpolation** projects into an appropriate local UTM zone, follows
  increasing route progress, and interpolates only between GPS samples that bracket
  a stop within the snap threshold. Unobserved stops and conservative loop skips
  are explicit; nothing is filled with zero.
- **OTP** is on-time matched stop arrivals over all matched stop arrivals, with the
  inclusive window `[-60 s, +300 s]`. **EWT** is computed only for adequate-coverage
  high-frequency corridors with enough observed headways. **Ghost candidates** are
  active trips with no eligible trajectory sample only when collector coverage is
  adequate.
- **Publication gate:** initial thresholds are coverage ≥ 0.90 and at least 10
  matched arrivals for OTP; EWT further needs at least five headways per eligible
  stop/direction group. Otherwise the value is `null`. These are provisional and
  require pilot calibration.

Full definitions, edge cases and limitations: [docs/METHODOLOGY.md](docs/METHODOLOGY.md).
Schemas and units: [docs/DATA_DICTIONARY.md](docs/DATA_DICTIONARY.md). Observed
live smoke checks and what remains before publishing scores:
[docs/PILOT_NOTES.md](docs/PILOT_NOTES.md). Local Lighthouse results and the lazy
map-loading tradeoff: [docs/PERFORMANCE.md](docs/PERFORMANCE.md).

## Verification

```bash
# Python SDK — coverage floor is enforced at 95%.
cd packages/python
../../.venv/Scripts/python.exe -m pytest --cov=my_transit_live --cov-report=term-missing --cov-fail-under=95
cd ../..

# Pipeline — synthetic known-distance trajectories, quality gates and I/O.
.venv/Scripts/python.exe -m pytest pipeline/tests -q

# Cross-language SDK and static web.
npm --prefix packages/typescript test
npm --prefix packages/typescript run build
npm --prefix web test
npm --prefix web run build
```

Tests never need the live API. The fixture bytes and expected canonical JSON live
under [tests/fixtures](tests/fixtures); the protobuf fixture contains deliberately
stale, drifting, incomplete and anonymous records to lock in defensive behavior.
Manual upstream checks are separate and are not a stability guarantee.

## Repository layout

```
config/feeds.json                 canonical services, endpoints, bboxes and thresholds
packages/python/                 my-transit-live Python distribution + offline tests
packages/typescript/             npm distribution + parity tests
pipeline/                        fetch_static, sample_realtime, aggregate_daily, analytics
web/                             Vite + React + TypeScript + MapLibre static app
tests/fixtures/                  deterministic protobuf and canonical golden output
docs/                            methodology, data dictionary, operations
.github/workflows/               CI, Cloudflare deploy, static refresh, sampling, archive, release
```

## Contributing and scope

Good first issues include adding or correcting a city registry entry, refining a
provisional bbox with evidence, improving documentation and adding city views
without touching decoder/interpolation internals. Read
[CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md) and the
[issue templates](.github/ISSUE_TEMPLATE). Maintainers require passing CI and
review on `main`; generated data is not hand-edited.

Business goals such as GitHub stars, toolkit downloads, community-built bots,
contributors and sustained collection uptime are measured after release. They are
not claims baked into the product. The initial deliverable targets zero marginal
hosting cost within public Cloudflare and GitHub allowances, not unlimited traffic, a 99% uptime
SLA or a first-in-Malaysia assertion. Trip updates and service alerts are not yet
available from the upstream realtime API, and the map does not promise arrival
times. Native apps, accounts and ads are out of scope.

## Licence and attribution

Code and original documentation: [MIT](LICENSE). Derived data and documentation
incorporating upstream material: [CC BY 4.0](LICENSE-DATA). GTFS Static and Realtime
feeds are published by data.gov.my under CC BY 4.0. Credit the Government of
Malaysia and the operators named in each service entry; do not imply endorsement.
