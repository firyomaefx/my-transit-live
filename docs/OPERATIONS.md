# Operations runbook

## What runs where

| Surface | Runtime | Notes |
|---|---|---|
| Public map | Cloudflare Workers Static Assets | Production at `transit.duitpoket.fun`, with `my-transit-live.ipo-hunter.workers.dev` fallback; each browser requests its selected upstream feed directly, one refresh loop, at least 30 s apart |
| SDKs | PyPI / npm release artifacts | No service creds injected into packages |
| Static schedules | GitHub Actions at 20:00 UTC | 15 endpoints; serialized at 16 s intervals (~4 min) |
| Realtime sample | Three bounded GitHub Actions sessions per day | Artifacts, not raw data in git; sessions have deliberate gaps and no uptime SLO |
| Daily summaries | Orphan `data` branch | Compact JSON/CSV/Parquet; readable on the static site where built |
| Direct answers/API queries | None | No backend, accounts, ads or tracker |

## GitHub Actions schedule

All cron times are UTC; Malaysia is UTC+8 with no daylight saving.

- `static-refresh.yml`: `0 20 * * *` → 04:00 MYT. Downloads and validates all
  static ZIPs serially, preserving the last good archive on failure.
- `sample-realtime.yml`: `0 22,4,10 * * *` → roughly 06:00, 12:00 and 18:00 MYT.
  Each job samples at most about 5 h 45 min and stops before the six-hour job
  limit. Queuing jitter and missing sessions lower measured coverage.
- `daily-archive.yml`: `15 16 * * *` → 00:15 MYT after the preceding service day.
  Downloads recent sampling artifacts, refreshes static schedules, computes the
  previous Malaysia service day, updates reports and pushes compact files to the
  `data` branch.
- `deploy-cloudflare.yml`: on main pushes affecting the dashboard, after a
  successful `daily-archive.yml` run, or by manual dispatch. It merges generated
  web JSON from `data`, runs the locked `npm run deploy`, uploads an assets-only
  Worker through the project-pinned `cf` CLI and attaches the custom domain. If
  the Cloudflare repository secrets are not set, a notice is emitted and the
  upload steps are skipped without failing or disturbing the current deployment.

Cloudflare Workers Static Assets serves the public site without a server process;
no paid add-on was enabled. Cloudflare and GitHub account quotas still apply.
GitHub-hosted standard runners are free without a minute allowance on public
repositories, but schedule timing, artifact retention and cache eviction are
platform constraints. The target is zero marginal cost within those allowances,
not an availability guarantee. Scheduled workflows can be disabled after
inactivity. External map style hosts have their own terms.

## Upstream budget

The official rate limit documentation states 4 requests per minute for GTFS
Static and Realtime. Every `AsyncTransitClient` uses a serialized limiter with a
minimum interval of 16 s. The pipeline never launches parallel runners to increase
request rate. HTTP 429 responses defer requests using `Retry-After`; persistent
failure raises a typed error and is recorded in the run, not hidden.

With 14 realtime endpoints one full round is 224 s; individual endpoints are
observed about every 3.7 min. This is not the upstream's 30-second publication
cadence. A full-fidelity historic archiver requires an operator-approved quota or
dedicated collector and is outside this repository's bounded collector mode.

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

## Dashboard deployment (Cloudflare)

Cloudflare is the primary public deployment. Work from `web/` with Node.js 22.18+
and the lockfile-pinned `cf` CLI:

```bash
cd web
npm ci
npm test
npm run deploy:dry   # typecheck + build + cf dry run, no traffic changes
npm run deploy       # typecheck + Cloudflare build/upload/trigger deploy
```

The local operator uses `cf auth whoami` (OAuth stored by `cf` outside the repo).
For CI, add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as encrypted
repository secrets and use a scoped token with the Workers deployment permissions
needed for this account (review Cloudflare's API token templates and apply least
privilege; custom-domain trigger deployment may also need zone read/DNS trigger
access). Do not put tokens in committed files.
The Worker has no bindings or runtime secrets; all live-data requests happen in
the visitor's browser.

Source of truth:

- [web/cloudflare.config.ts](../web/cloudflare.config.ts) names Worker
  `my-transit-live`, sets compatibility date `2026-12-15`, enables the
  `workers.dev` fallback, attaches `transit.duitpoket.fun` and declares an
  assets-only Worker.
- [web/vite.config.ts](../web/vite.config.ts) adds the official Cloudflare Vite
  plugin. Both `npm run build` and `cf build/deploy` emit
  `.cloudflare/output/v1` (ignored generated output); `npm run preview` serves
  that build locally. The plugin is part of the production build, not a
  deploy-only afterthought.
- Deployment builds the static asset bundle, not a server. A missing path returns
  404; the app uses query parameters and does not need an SPA history fallback.
- If the custom domain certificate or DNS was just created, a first request can
  briefly return a Cloudflare 5xx while records propagate. Retry and confirm with
  `cf dns records list --zone duitpoket.fun --name transit.duitpoket.fun`.
- This computer's system resolver returned loopback for `workers.dev` during
  verification. The custom domain resolved and rendered normally. `curl --doh-url
  https://cloudflare-dns.com/dns-query` also confirmed the public workers.dev URL
  returned HTTP 200; use the custom domain as the user-facing link.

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
4. **Cloudflare or GitHub outage:** Cloudflare keeps the previous deployed Worker
   version; the last committed `data` branch remains in Git. Rerun the failed
   build/deploy or `npm --prefix web run deploy`; daily generation is idempotent.
5. **Incorrect calculation:** preserve the affected inputs, add a regression fixture,
   fix, rerun the service date, and document the correction. Do not rewrite history.

## GitHub publication and ownership

The public repository is
[firyomaefx/my-transit-live](https://github.com/firyomaefx/my-transit-live), with
`main` and the orphan `data` branch pushed. The authenticated account was
`firyomaefx`; GitHub refused organization creation under `MyTransit`, so the
repository was published from the available account at the user's request. If it
is transferred to another owner or organization, update the README badge URLs and
any hard-coded owner references; Git remotes and GitHub workflow URLs follow the
new home. The Cloudflare deployment does not depend on repository ownership.

CI runs on pushes to `main`. The historical collection workflows are committed and
scheduled, but their first scheduled observations and a 14-day pilot still need
review. The Cloudflare deployment workflow waits for the account token secrets
described above before uploading automatically. PyPI/npm trusted publishing
requires owner configuration in each registry before the tag workflow can release.
