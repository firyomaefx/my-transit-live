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

This is a local lab measurement, not a GitHub Pages production Lighthouse score.
The external map style, upstream API latency and GitHub Pages delivery are not
controlled by this repository. Re-measure deployment performance after Pages is
enabled if a public claim is desired.
