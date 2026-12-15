# my-transit-live static dashboard

A Vite + React + TypeScript + MapLibre GL JS site deployed as static assets on
GitHub Pages. There is no backend, account system, key or analytics tracker.

## Develop and build

```bash
npm ci
npm run dev       # local Vite server
npm test          # 54 offline tests, including transport/decode/enrichment
npm run build     # tsc --noEmit && vite build → dist/
npm run preview   # serve dist/
```

`VITE_BASE_PATH` is honored by `vite.config.ts`; `actions/configure-pages` supplies
the GitHub Pages project base path during deployment. The fallback is portable
`./`, so assets and generated data resolve under a subpath rather than assuming
the domain root. `.env.example` documents optional settings.

## Live data behavior

- The registry is copied from canonical `config/feeds.json`; there are 14 logical
  services and 13 live ones. **Rapid Rail KL is schedules-only**, so selecting it
  makes no realtime request and no positions are fabricated.
- The browser requests only the selected service directly from data.gov.my. It
  decodes the GTFS-Realtime protobuf itself and applies the same freshness,
  future-clock-skew, bbox and eligibility rules as the SDKs.
- One timer owns refresh. The default is 45 seconds with a hard 30-second lower
  bound; manual refresh respects the same minimum interval and upstream
  `Retry-After`. Changing the service or leaving the page aborts the in-flight
  request. Seremban makes its A then B requests sequentially, separated within
  that loop so the two-operator feed stays inside the published four-per-minute
  budget. There is no multi-service prefetch fan-out.
- Map positions are an input visualization, **not arrival predictions**. The
  accessible List tab exposes each vehicle's raw trip/route, reported time and
  quality flags. When MapLibre or its third-party style fails, the roster remains
  available and the failure is stated.
- 429 and other upstream errors produce a typed human-readable offline/cooldown
  state. A first-load failure shows no substitute sample positions. A later
  failure keeps the last good snapshot only with a clear stale/error notice.

The default style URL is `https://tiles.openfreemap.org/styles/liberty`; override
`VITE_MAP_STYLE_URL` to use another MapLibre style. Tile/style availability and
terms are third-party, separate from GitHub Pages. The initial board is the
accessible live vehicle roster; choosing the **Map** tab loads the split MapLibre
chunk on demand. This avoids charging every visitor the map engine's startup cost
before they ask for it.

## Historical scorecards

`public/data/index.json` is a deliberate empty index until the pipeline publishes
evidence. The Scorecard section reads it and any `daily-YYYY-MM-DD.json` using
the base-aware `import.meta.env.BASE_URL`; missing/insufficient data is an explicit
state. The production workflow copies generated `web/` JSON from the orphan
`data` branch into `public/data` before `npm run build`. Empty or `null` metrics
are never rendered as a good performance score.

## Offline verification

Tests under `src/tests` cover config/counts, base-path resolution, protobuf
decoding and quality flags using fixture bytes, formatting, transport errors,
rate cooldown and Seremban sequencing, scorecard absence/gating and malformed
history. They make no live API requests. Manual browser checks during development
used the built preview with a live Rapid Bus KL snapshot, the List tab, the
static-only Rapid Rail state, and a real upstream 429 cooldown. See
[`../docs/PILOT_NOTES.md`](../docs/PILOT_NOTES.md) for the limits of those checks.

Data attribution: data.gov.my and named operators, CC BY 4.0. Code: MIT.
