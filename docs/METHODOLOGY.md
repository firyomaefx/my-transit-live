# Data quality and reliability methodology

**Version 1.0 · provisional thresholds, pilot calibration required**

my-transit-live turns public vehicle positions into observability data. This page
states exactly what is measured, which observations are excluded, and when a
number is withheld. Source feeds are published by
[data.gov.my](https://developer.data.gov.my/realtime-api/gtfs-realtime) under
CC BY 4.0. Attribution belongs to the Government of Malaysia and the operators.

## 1. Normalize before measuring

Every protobuf vehicle entity is decoded into a versioned observation with its
original trip/route IDs and source endpoint. Malformed entities become issues.

| Condition | Representation | Used for analytics? |
|---|---|---|
| Coordinates inside the service's reviewed envelope | `geo_status: valid`, `is_valid_geo: true` | Yes, if fresh |
| Coordinates outside the envelope (E028 drift) | `geo_status: out_of_bounds`, `is_valid_geo: false` | No |
| No reviewed envelope | `geo_status: unknown`, `is_valid_geo: false` | No |
| Vehicle timestamp older than 120 s at fetch | `is_stale: true` | No |
| Missing timestamp | `is_stale: true`, `missing_timestamp` | No |
| More than 60 s ahead of fetch clock | `future_timestamp`, `is_eligible: false` | No |
| Non-vehicle entity, missing position, invalid WGS84 coordinate | Issue, skipped | No |

`is_eligible` is true only for a fresh, non-future, in-bounds observation. A
missing vehicle ID does not by itself discard a position, but it limits trajectory
grouping. Bounding boxes are **provisional service-area envelopes**, not legal
boundaries or precise coverage polygons. Missing boxes never imply invalidity.

Static GTFS is refreshed daily at 04:00 Malaysia time. A failed update leaves the
last validated cache in place. Calendar exceptions and active service IDs are
evaluated for the Malaysia service date. GTFS times above 24:00 are anchored to the
previous service day. Realtime IDs are matched exactly first, then by a unique
tail after documented `weekday_`, `weekend_`, `daily_` or eight-digit prefixes.
Two active candidates are **ambiguous** and are not guessed. Valid routes without
`stop_times` rows retain route metadata and do not abort a feed.

## 2. Collection coverage comes first

The upstream limit is four requests per minute. A serialized collector waits at
least 16 seconds between starts and never fans out to bypass that budget. Across
14 realtime endpoints, one round takes about 224 seconds, so each feed is revisited
roughly every 3.7 minutes. GitHub Actions scheduling can add delay and runs are
not continuous for the full day.

For each service date:

```
expected captures per feed = operational seconds (06:00–23:30 MYT) / (16 s × 14)
coverage_ratio = min(1, successful captures dated that day / expected captures)
```

A feed is coverage-adequate at `coverage_ratio ≥ 0.90`. This threshold and the
other initial thresholds below are configurable and **must be recalibrated from a
multi-day pilot**. Coverage accounts for collector presence, not GPS accuracy or
operator feed quality.

## 3. Trajectory-to-stop interpolation

1. Group eligible observations by reconciled static trip, vehicle and source
   endpoint; sort by GPS timestamp.
2. Project the trip's direction-specific `shapes.txt` polyline into a local UTM
   zone chosen from its longitude (EPSG:326xx; a peninsular RSO projection is not
   used for Borneo). Use stop-to-stop straight-line geometry only when a shape is
   absent.
3. Snap positions within 100 m of the polyline and track increasing distance along
   the line. Backward jumps are discarded. Repeated stop IDs and a stop whose
   projected progress does not strictly increase are skipped; this deliberately
   leaves loop routes partially or wholly unmeasured rather than snapping them to
   the wrong loop occurrence.
4. For each ordered stop inside the observed progress range, find the two
   consecutive observations that bracket its projected progress. A stop with no
   bracketing positions is **unobserved**, not a zero-second delay.
5. Linearly interpolate the crossing timestamp from distance and time. Compare it
   with the scheduled arrival anchored in `Asia/Kuala_Lumpur`. For an early
   morning trip after midnight this anchor is the relevant service day.

`shape_id` direction, stop sequence and decreasing GPS quality remain limitations.
Geometry without a usable shape or stops is flagged, never fabricated.

## 4. Metrics and suppression rules

Thresholds are [config/feeds.json](../config/feeds.json) values at the time of the
run and are copied into each daily JSON so historical results remain interpretable.

### On-Time Performance (OTP)

```
OTP % = matched stop arrivals with -60 s <= delay <= +300 s / matched stop arrivals × 100
```

The window is inclusive. Early arrivals earlier than 60 s and arrivals later than
300 s are not on time. Matched stop arrivals, not all scheduled trips, form the
denominator; ghost candidates are reported separately. A feed or route publishes
OTP only when coverage is adequate **and** at least 10 stop arrivals were matched.
Otherwise `otp_percent` is `null` and publication status is `insufficient_data`.
Observed counts remain visible for auditing.

### Excess Wait Time (EWT)

For an adequate-coverage route, at each stop and direction with at least five
consecutive observed arrival headways, compute scheduled headway from active
ordered schedules at that stop. Apply EWT only when its median is positive and at
most 15 minutes:

```
EWT (minutes) = Σ hᵢ² / (2 Σ hᵢ) − H_scheduled / 2
```

`hᵢ` are consecutive observed arrival gaps in minutes; `H_scheduled` is the
scheduled headway. Route EWT is the headway-count-weighted mean of its eligible
stop/direction groups; the JSON includes group and headway counts. Sparse sampling
can make observed gaps unrepresentative. That is why coverage and minimum sample
gates apply, and why EWT remains `null` for low-frequency routes or insufficient
data. EWT is a bunching measure, not a prediction for an individual rider.

### Ghost-bus candidates

For an adequate-coverage feed, every active trip on the service date that has zero
eligible trajectory observations is a ghost-bus **candidate**:

```
candidate ghost rate % = (scheduled active trips − observed active trips) / scheduled active trips × 100
```

A collector outage, a static/realtime mismatch, an invalid GPS feed or missing
service-date schedule lowers coverage: when coverage is inadequate, ghost counts
and rate are `null`. Even with adequate collector coverage, candidates are
signals for investigation—not proof that an operator cancelled a trip. Route-level
counts use the reconciled active static trip list.

## 5. What is intentionally not claimed

- A missing observation is not a missing bus.
- A live map position is not an arrival prediction or service guarantee.
- Coverage is collector presence, not a random sample of every vehicle or trip.
- The 11, 14 and 99% business targets are goals. No uptime or "first in Malaysia"
  claim is encoded as a measured result.
- Comparisons across modes and operators should use counts, coverage and stated
  windows. The dashboard does not award a composite city grade from insufficient
  or mixed data.

## 6. Reproducibility and corrections

Fixtures under [tests/fixtures](../tests/fixtures) are deterministic and commit the
protobuf bytes and canonical expected JSON. Python and TypeScript SDKs produce
byte-identical canonical JSON for those fixtures. Pipeline tests generate a
synthetic high-frequency line, a known constant-speed trajectory, and exact
expected delay/OTP/ghost results without network access.

If an upstream or formula error is found, open an issue with the affected service
date and route. Corrections replace a full service-date summary through an
idempotent rerun and record the reason in the pull request. Never silently edit a
historical metric.
