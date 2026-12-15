# Data dictionary

Schema version **1.0.0**. Canonical JSON uses sorted keys, compact separators and
integral floats represented as integers. Python and TypeScript must match the
shared golden fixtures byte-for-byte.

## Registry — `config/feeds.json`

`schema_version`, `timezone`, `source` attribution/licence and `api` thresholds.
`services[]` contains a logical service:

| Field | Meaning |
|---|---|
| `id`, `name`, `city`, `region`, `mode` | display and grouping identity; `rapid-rail-kl` is `static_only` |
| `static_url` / `static_urls` | CC BY 4.0 GTFS ZIP endpoints; Seremban has A and B |
| `realtime_urls[]` | protobuf endpoints merged into one logical service |
| `bbox` | `[min_lon, min_lat, max_lon, max_lat]` provisional envelope |
| `bbox_provenance` | why the box exists and what review it needs |
| `trip_id_strategy` | reconciliation policy (`exact_then_prefix`) |
| `attribution` | operator credit |

There are 14 logical services: 13 realtime services with 14 realtime endpoints
(Seremban A/B), and one static-only service. Static endpoints total 15.

## `VehicleObservation`

| Field | Type | Notes |
|---|---|---|
| `feed_id`, `endpoint_id`, `source_url` | string | logical service and provenance |
| `vehicle_id`, `vehicle_label` | string or null | upstream vehicle descriptor |
| `raw_trip_id`, `raw_route_id` | string or null | verbatim upstream identifiers |
| `trip_id`, `route_id` | string or null | reconciled static trip and selected route |
| `trip_match_method` | enum | `not_requested`, `exact`, `normalized`, `unmatched`, `ambiguous` |
| `lat`, `lon` | number | WGS84 rounded to 6 decimals (~0.1 m) after decoding float32 |
| `bearing`, `speed` | number or null | upstream values when present |
| `vehicle_timestamp`, `fetched_at`, `feed_timestamp` | integer Unix seconds or null | GPS time, local receive time, feed header time |
| `is_valid_geo`, `geo_status` | boolean, enum | `valid`, `out_of_bounds`, `unknown` |
| `is_stale` | boolean | older than 120 s, missing timestamp, or missing feed time |
| `is_eligible` | boolean | in bounds, fresh, not future-skewed |
| `quality_flags` | sorted string array | machine-readable reasons |

Flag names: `missing_timestamp`, `stale_timestamp`, `future_timestamp`,
`unknown_service_bbox`, `outside_service_bbox`, `missing_vehicle_id`.

## `FeedSnapshot`

`schema_version`, `feed_id`, `fetched_at`, optional `feed_timestamp`, `vehicles[]`,
`issues[]` and `stats`. Stats count decoded vehicles, emitted vehicles, invalid geo,
stale, eligible and issues. Issues have `code`, `message`, optional `endpoint_id`
and `entity_index`; they do not include stack traces in the public contract.

`to_geojson(snapshot)` returns a `FeatureCollection` with `metadata` and point
features. Ineligible vehicles are excluded unless `include_ineligible=true`. The
point ID is `<endpoint_id>:<vehicle_id|raw_trip_id|unknown>` and properties omit
`lat` and `lon`.

## Sampling shard (Parquet, zstd)

One row per emitted vehicle observation. Columns are the raw fields listed above
except trip reconciliation fields, which are not yet applied at capture time;
`quality_flags` is a JSON array string. Session `manifest.json` contains
`session_id`, `started_at`, `finished_at`, shard paths, and a capture record per
feed/cycle with requested/fetched times, status and counts. A session error does
not discard captures from other feeds.

## Daily summary

`{
  "schema_version": "1.0.0",
  "kind": "daily-transit-reliability",
  "service_date": "YYYY-MM-DD",
  "timezone": "Asia/Kuala_Lumpur",
  "attribution": "...",
  "licence": "CC BY 4.0",
  "published_feeds": 0,
  "insufficient_feeds": 0,
  "thresholds": {
    "minimum_sampling_coverage": 0.9,
    "minimum_matched_arrivals": 10,
    "minimum_ewt_headways": 5,
    "otp_early_seconds": 60,
    "otp_late_seconds": 300,
    "high_frequency_headway_seconds": 900
  },
  "feeds": {
    "rapid-bus-kl": {
      "name": "Rapid Bus KL",
      "city": "Kuala Lumpur",
      "region": "Klang Valley",
      "mode": "BUS",
      "attribution": "...",
      "coverage_ratio": 0.912,
      "coverage_adequate": true,
      "publication_status": "published",
      "scheduled_trips": 0,
      "observed_trips": 0,
      "ghost_candidates": 0,
      "ghost_rate_percent": 0,
      "matched_arrivals": 0,
      "on_time_arrivals": 0,
      "otp_percent": 0,
      "ewt_minutes": null,
      "routes": {
        "R1": {
          "scheduled_trips": 0,
          "observed_trips": 0,
          "ghost_candidates": 0,
          "ghost_rate_percent": 0,
          "matched_arrivals": 0,
          "on_time_arrivals": 0,
          "early_arrivals": 0,
          "late_arrivals": 0,
          "otp_percent": 0,
          "ewt_minutes": null,
          "ewt_headways": 0,
          "ewt_stop_groups": 0,
          "publication_status": "published",
          "coverage_adequate": true
        }
      },
      "diagnostics": {
        "eligible_observations": 0,
        "unmatched_observations": 0,
        "trips_without_stop_times": 0,
        "trips_without_geometry": 0,
        "loop_or_backward_stops_skipped": 0,
        "stops_outside_observed_progress": 0
      },
      "observation_rows": 0
    }
  },
  "routes": []
}`

The numbers shown above illustrate types only; they are not sample observations.
A `null` metric means the threshold was not met. `routes[]` is the flat tabular
view (same fields plus `service_date`, `feed_id`, `city`, `coverage_ratio`),
written to CSV and Parquet. `coverage_ratio` is collector coverage, not a probability.

## Generated files

```
data/daily/YYYY/MM/YYYY-MM-DD_summary.json
data/daily/YYYY/MM/YYYY-MM-DD_summary.csv
data/daily/YYYY/MM/YYYY-MM-DD_summary.parquet
web/daily-YYYY-MM-DD.json
web/index.json
```

The live `rapid-bus-kl` filename is an illustration of key shape, not a committed
row. Do not interpret documentation examples as captured results.

### Dashboard scorecard index (`web/index.json`)

`pipeline.analytics.build_scorecard_index` projects the latest daily result for the
static dashboard. It contains `schema_version`, `kind: "reliability-index"`,
`status` (`empty`, `insufficient`, `partial`, `available`), `message`, `latest`,
`days`, `thresholds` and `services[]`. Each service has `id`, `name`, `status`
(`measured` or `insufficient`), optional `reason`, and a `metrics[]` array of
`{id,label,value,unit,hint}`.

Only gated non-null values become metrics: `otp_percent` (`%`), `ewt_minutes`
(`minutes`, when an eligible high-frequency group exists), and
`ghost_rate_percent` (`%`, candidates). An insufficient service has `metrics: []`
and a reason. The committed starter index is explicitly `status: "empty"` with
`services: []`; it is never a zero score or a synthetic sample. The frontend reads
this file at the base-aware `data/index.json` path and also supports a fresh clone
with no generated scores.
