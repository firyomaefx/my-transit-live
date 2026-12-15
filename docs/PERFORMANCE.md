# Performance verification

## 2026-12-15 — production build, Lighthouse 12.8.2

The final `web/dist` build was served locally from the production `vite preview`
and audited by Lighthouse using installed desktop Chrome in headless mode. No
Lighthouse settings were overridden, so these are Lighthouse's default mobile
**simulated throttling** results, not a claim about every device or network.

| Category | Score |
|---|---:|
| Performance | **99** |
| Accessibility | **100** |
| Best practices | **100** |

| Metric | Value |
|---|---:|
| First Contentful Paint | 1.7 s |
| Largest Contentful Paint | 1.8 s |
| Total Blocking Time | 10 ms |
| Cumulative Layout Shift | 0 |
| Speed Index | 1.7 s |

The initial live board is the accessible vehicle roster, so first paint does not
load the MapLibre runtime. Selecting **Map** loads MapLibre and its worker on
demand; a live browser check against the final build confirmed the map canvas,
external OpenFreeMap style and current Rapid Bus KL positions rendered after
selection. A table/list alternative is always available. When an initial feed
request is rate-limited (HTTP 429), the app shows its cooldown without inventing
positions; a later failure keeps the last good snapshot only with a clear notice.

## 2026-12-16 — public Cloudflare URL check

The deployed site at `https://transit.duitpoket.fun/` was also measured with the
same Lighthouse version and default mobile simulated settings, one run:

| Category / metric | Public Cloudflare run |
|---|---:|
| Performance | 90 |
| Accessibility | 100 |
| Best practices | 82 |
| First Contentful Paint | 2.5 s |
| Largest Contentful Paint | 3.2 s |
| Total Blocking Time | 10 ms |
| Cumulative Layout Shift | 0 |

The public run had slower paint timing than the local build and its only
best-practices deductions were deprecated-API warnings inside Cloudflare's
injected `cdn-cgi/challenge-platform` script (`FencedFrame` and
`StorageType.persistent`), not application JavaScript. Cloudflare's bot challenge,
real network latency and the external map style are outside this repository's
control. The local application measurement remains 99/100/100; the public edge
run is reported separately rather than replaced by the better lab number.
