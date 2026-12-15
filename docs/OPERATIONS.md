# Operations runbook

## What runs where

| Surface | Runtime | Notes |
|---|---|---|
| Public map | GitHub Pages static assets | Each browser requests the selected upstream feed directly, one refresh loop, at least 30 s apart |
| SDKs | PyPI / npm release artifacts | No service creds injected into packages |
| Static schedules | GitHub Actions at 20:00 UTC | 15 endpoints; serialized at 16 s intervals (~4 min) |
| Realtime sample | Three bounded GitHub Actions sessions per day | Artifacts, not raw data in git; sessions have deliberate gaps and no uptime SLO |
| Daily summaries | Orphan `data` branch | Compact JSON/CSV/Parquet; readable on the static site where built |
| Direct answers/API queries | None | No backend, accounts, ads or tracker |

## GitHub Actions schedule

All cron times are UTC; Malaysia is UTC+8 with no daylight saving.

- `daily-archive.yml` / static refresh: `0 20 * * *` → 04:00 MYT. Downloads and
  validates all static ZIPs serially, preserving the last good archive on failure.
- `sample-realtime.yml`: `0 22,4,10 * * *` → roughly 06:00, 12:00 and 18:00 MYT.
  Each job samples at most about 5 h 45 min and stops before the six-hour job
  limit. Queuing jitter and missing sessions lower measured coverage.
- `finalize-daily.yml`: `15 16 * * *` → 00:15 MYT after the preceding service day.
  Downloads recent sampling artifacts, refreshes static schedules, computes the
  previous Malaysia service day, updates reports and pushes compact files to the
  `data` branch.
- `deploy-pages.yml`: on main pushes and daily after finalization. It builds the
  static site and publishes through the official Pages actions.

GitHub-hosted standard runners are free without a minute allowance on public
repositories, but schedule timing, artifact retention, cache eviction and Pages
limits are platform constraints. The target is zero marginal operating cost
within those allowances, not an availability guarantee. Scheduled workflows can
be disabled after inactivity. External map style hosts have their own terms.

## Upstream budget

The official rate limit documentation states 4 requests per minute for GTFS
Static and Realtime. Every `AsyncTransitClient` uses a serialized limiter with a
minimum interval of 16 s. The pipeline never launches parallel runners to increase
request rate. HTTP 429 responses defer requests using `Retry-After`; persistent
failure raises a typed error and is recorded in the run, not hidden.

With 14 realtime endpoints one full round is 224 s; individual endpoints are
observed about every 3.7 min. This is not the upstream's 30-second publication
cadence. A full-fidelity historic archiver requires an operator-approved quota or
dedicated collector and is outside this repository's GitHub-only mode.

## Manual local run

```bash
uv venv .venv
uv pip install --python .venv/Scripts/python.exe -e "packages/python[dev,pipeline]"
# macOS/Linux: .venv/bin/python
set MY_TRANSIT_LIVE_CONFIG=config/feeds.json

# Optional live smoke; two requests are ~16 seconds apart for Seremban.
.venv/Scripts/python.exe -m pipeline.fetch_static --feed rapid-bus-kl --report static-refresh-report.json
.venv/Scripts/python.exe -m pipeline.sample_realtime --max-cycles 1 --output captures
.venv/Scripts/python.exe -m pipeline.aggregate_daily --captures captures --output data/daily
```

On Windows use `$env:MY_TRANSIT_LIVE_CONFIG = "config/feeds.json"` and
`.venv\Scripts\python.exe`. The SDK normally locates `config/feeds.json` at the
repository root without the environment variable. The cache defaults to
`~/.cache/my-transit-live`; `GTFSCache(root=...)` or `MY_TRANSIT_LIVE_CACHE`
overrides it.

## Artifacts, retention and privacy

- Raw normalized shards are workflow artifacts and expire. They contain public
  vehicle positions and agency IDs, not rider or account data.
- Durable files contain compact daily metrics with source, coverage and thresholds.
- `data` branch and `web/` JSON are generated, never hand-edited. Full-date reruns
  replace that date's files.
- Storage budgets and retention should be reviewed as history grows. Git is not a
  bulk object store; raw observations do not belong on `main` or `data`.
- Never commit credentials. Publishing uses GitHub OIDC trusted publishing;
  configure the package owner's PyPI/npm trusted-publisher entries first.

## If something breaks

1. **Feed 403/429/5xx:** check the workflow log and upstream status; keep last good
   static cache. Do not reduce limiter intervals.
2. **Malformed feed:** SDK raises `FeedDecodeError`; per-entity anomalies are issues.
   Keep the binary as an offline fixture only if it contains no secrets (feeds are
   public) and does not exceed fixture-size norms.
3. **Low or uneven coverage:** metrics become `insufficient_data`/`null` by design.
   Do not force publication by lowering thresholds without a reviewed methodology PR.
4. **GitHub outage or Pages failure:** the previous deployed static site/data branch
   remains. Rerun the failed job; daily generation is idempotent.
5. **Incorrect calculation:** preserve the affected inputs, add a regression fixture,
   fix, rerun the service date, and document the correction. Do not rewrite history.

## Organization publication prerequisites

The target is `MyTransit/my-transit-live`. The current local GitHub login must have
permission to create/configure that repository, pages and branch rules. If it does
not, the local repository and CI outputs are complete deliverables; do not publish
under another owner. PyPI/npm trusted publishing requires owner configuration in
each registry before the tag workflow can release.
