# my-transit-live (TypeScript)

Typed, defensive decoding for Malaysia's public GTFS-Realtime vehicle feeds.
This package is the TypeScript counterpart of the Python SDK: it uses the same
canonical `config/feeds.json` registry, domain models, data-quality rules,
trip-matching semantics and canonical JSON representation.

```ts
import {
  AsyncRateLimiter,
  TransitClient,
  canonicalJson,
  decodeVehiclePositions,
  loadRegistry,
  toGeoJSON,
} from "my-transit-live";

const registry = loadRegistry();
const service = registry.get("rapid-bus-kl");

// Node 22 async SDK: built-in fetch, one shared 16s serialized limiter.
const client = new TransitClient({
  registry,
  fetchImpl: fetch, // injectable; defaults to globalThis.fetch
  now: () => Date.now() / 1000,
  limiter: new AsyncRateLimiter(registry.api.min_request_interval_seconds),
});
const snapshot = await client.getVehiclePositions("rapid-bus-kl");

// Decode-only path for payloads you fetched elsewhere:
const decoded = decodeVehiclePositions(payloadBytes, {
  feed_id: service.id,
  source_url: service.realtime_urls[0],
  fetched_at: Math.floor(Date.now() / 1000),
  bbox: service.bbox,
  stale_after_seconds: registry.api.stale_after_seconds,
  future_skew_seconds: registry.api.future_skew_seconds,
});

for (const vehicle of decoded.vehicles) {
  if (vehicle.is_eligible) console.log(vehicle.vehicle_id, vehicle.lat, vehicle.lon);
}

const stable = canonicalJson(decoded);
const geojson = toGeoJSON(decoded); // eligible observations only
```

`decodeVehiclePositions` also accepts the camelCase option aliases `feedId`,
`sourceUrl`, `fetchedAt`, `staleAfterSeconds` and `futureSkewSeconds`.
`toGeoJSON(snapshot, { include_ineligible: true })` keeps flagged records.

## Data-quality rules

These match the Python implementation exactly:

- Coordinates are rounded to six decimals (protobuf floats are float32).
- Missing, zero or negative timestamps are `null`, flagged
  `missing_timestamp` + `stale_timestamp`, treated as stale and ineligible.
- `stale_timestamp` when `fetched_at - timestamp > stale_after_seconds` (120s).
- `future_timestamp` when `timestamp - fetched_at > future_skew_seconds` (60s).
- With `bbox` `[minLon, minLat, maxLon, maxLat]`, positions inside the inclusive
  envelope are `valid`; outside positions are `out_of_bounds` and flagged
  `outside_service_bbox`. Without a bbox all observations are `unknown`,
  flagged `unknown_service_bbox` and ineligible.
- A missing or empty vehicle descriptor id adds `missing_vehicle_id`; the
  observation can still be eligible.
- `quality_flags` are sorted and unique; `stats` counts emitted vehicles, issues
  and eligibility deterministically.
- `canonicalJson` emits compact, code-point-sorted-key JSON with integral
  floats printed as integers and rejects non-finite numbers.

## Public API

- Registry: `loadRegistry`, `parseRegistry`, `defaultRegistryPath`,
  `registryPathCandidates`, `endpointIdFromUrl`, and the `Registry`, `Service`
  and `ApiSettings` types. `Registry.get(id)` throws `FeedNotFoundError`;
  malformed configuration throws `ConfigurationError`.
- Decoding: `decodeVehiclePositions`, `mergeSnapshots` (e.g. Seremban A/B),
  `FeedDecodeError`.
- Models (`zod` strict schemas and inferred types): `VehicleObservation`,
  `FeedIssue`, `FeedStats`, `FeedSnapshot`. All wire objects are snake_case and
  reject unknown fields.
- Geo: `toGeoJSON` / `to_geojson`.
- Trip matching: `matchTripId`, `normalizeTripKey` (exact first, then unique
  service-day/date-prefix tail; ambiguous tails are never guessed).
- Canonical JSON: `canonicalJson` / `canonical_json`, `canonicalizeNumbers`.
- Errors: `MyTransitError`, `ConfigurationError`, `FeedNotFoundError`,
  `StaticFeedUnavailableError`, `FeedFetchError`, `FeedDecodeError`.
- Async fetching: `TransitClient` (alias `AsyncTransitClient`) with
  `getVehiclePositions(feedId, { reconcile?, fetchImpl?, now?, limiter? })`.
  `AsyncRateLimiter` is a serialized limiter with injectable `clock` and `sleep`.

## Async client

`TransitClient` targets Node 22 and uses the built-in global `fetch` (no extra
HTTP dependency). Each client instance owns one shared serialized limiter,
created with `registry.api.min_request_interval_seconds` (16 seconds for the
canonical registry), so every request start is spaced by at least that interval.
Pass a custom `limiter` to the constructor or to a call when you need a
different policy or deterministic tests.

```ts
import { AsyncRateLimiter, TransitClient } from "my-transit-live";

const client = new TransitClient(); // registry + 16s shared limiter + built-in fetch
const live = await client.getVehiclePositions("rapid-bus-kl");
const seremban = await client.getVehiclePositions("mybas-seremban"); // A then B, merged

// Injectable collaborators (all optional per call or in the constructor):
const testClient = new TransitClient({
  registry,
  fetchImpl: fakeFetch,       // (url, init?) => Promise<Response>
  now: () => 1_700_000_101,   // epoch seconds, used for fetched_at
  limiter: new AsyncRateLimiter(0),
});
```

- `getVehiclePositions(feedId)` looks up the logical feed, fetches each
  `realtime_urls` entry sequentially through the limiter, decodes with the
  service bbox and registry thresholds, and returns a `FeedSnapshot`.
- Seremban's A/B endpoints are both fetched and merged; per-observation
  `endpoint_id`/`source_url` stay distinct. Repeated endpoint IDs are preserved.
- HTTP 429 is retried up to 3 total attempts. `Retry-After` (seconds; missing or
  invalid defaults to 30s) is passed to `limiter.defer`, which holds the next
  request start until the backoff elapses. Other non-2xx responses raise
  `FeedFetchError` with `status_code`/`statusCode`.
- Network/fetch failures and body-read failures are wrapped in typed
  `FeedFetchError`; malformed protobuf raises `FeedDecodeError`; static-only
  services such as `rapid-rail-kl` raise `StaticFeedUnavailableError`; unknown
  feed IDs raise `FeedNotFoundError`.
- `reconcile: true` is reserved for static-schedule reconciliation and currently
  raises `ConfigurationError` rather than silently ignoring the flag. Static
  GTFS caching/matching is not part of this minimal client.
- `now` returns epoch seconds (default `Date.now() / 1000`); `fetched_at` is
  truncated to an integer per response, matching the Python client.

The canonical registry is resolved from `MY_TRANSIT_LIVE_CONFIG`, then the
repository `config/feeds.json`, then the copy bundled with this package.

## Scripts

```sh
npm test          # vitest parity, model, geo, trip-matching and canonical tests
npm run typecheck # tsc --noEmit (strict)
npm run build     # tsup -> dist ESM, CJS, source maps and declarations
```

The parity test decodes `tests/fixtures/rapid-bus-kl.vehicle.pb` and asserts
`canonicalJson(snapshot)` is byte-for-byte equal to
`tests/fixtures/rapid-bus-kl.expected.json` (the same golden as the Python SDK).

Data sourced from data.gov.my is CC BY 4.0. Code is MIT.
