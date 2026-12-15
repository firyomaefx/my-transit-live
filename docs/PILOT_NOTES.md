# Pilot and live smoke notes

These are small engineering checks, **not** a 14-day pilot and not a national
reliability measurement. They are recorded so thresholds and limitations remain
grounded in observed behavior. Run dates are in Malaysia time (UTC+8).

## 2026-12-15 — first live checks

- Official docs fetched: 14 realtime endpoints (13 logical realtime services),
  15 static endpoints including static-only Rapid Rail KL; CC BY 4.0; published
  limit 4 requests/minute.
- Plain browser-like GET to `rapid-bus-kl`: HTTP 200 with
  `Access-Control-Allow-Origin: *`. A client sending
  `Accept: application/x-protobuf` received 406 in an early probe, so the SDK
  deliberately sends `Accept: */*`.
- Python SDK live decode, `rapid-bus-kl`: 20 emitted vehicles, all 20 eligible
  under the provisional KL envelope, no decode issues in that capture.
- Live reconciliation against a freshly fetched `rapid-bus-kl` static ZIP:
  20 observed vehicles → 13 exact matches, 0 normalized/ambiguous, 7 unmatched.
  The static archive was 1,698,296 bytes; parsed 2,106 trips, 139 routes and
  2,103 trips with `stop_times`. A later live round is not expected to reproduce
  these counts. They show why reconciliation diagnostics must ship beside scores.
- One serialized manual sampling round, 13 of 13 logical realtime captures
  succeeded (14 HTTP endpoints because Seremban merged A and B). It emitted 176
  vehicle observations, of which 165 passed the then-current freshness/bbox
  checks. Exclusions: 7 outside provisional envelopes (6 Alor Setar, 1 Kota
  Bharu), 3 stale, 1 future timestamp. This tiny round exposed city boxes that
  were too tight for legitimate regional BAS.MY service: the Alor Setar, Kota
  Bharu and other BAS.MY envelopes were widened to provisional state/regional
  envelopes afterwards. They remain unreviewed hygiene envelopes, not service
  boundaries. Bboxes were not fitted solely to these points.

| Service | Emitted in the one round | Eligible then |
|---|---:|---:|
| ktmb | 2 | 2 |
| rapid-bus-kl | 20 | 20 |
| rapid-bus-mrtfeeder | 45 | 44 |
| rapid-bus-penang | 45 | 45 |
| mybas-kangar | 1 | 0 |
| mybas-alor-setar | 18 | 12 |
| mybas-kota-bharu | 2 | 1 |
| mybas-kuala-terengganu | 1 | 0 |
| mybas-ipoh | 0 | 0 |
| mybas-seremban | 3 | 3 |
| mybas-melaka | 1 | 0 |
| mybas-johor | 37 | 37 |
| mybas-kuching | 1 | 1 |

The sample artifact is deliberately not committed as durable data. One round
gives a coverage ratio of about 1/281 ≈ 0.00356 for a feed, far below the 0.90
gate. Running the daily aggregator on it with only the Rapid Bus KL schedule
cached produced **0 published feeds, 1 insufficient feed**; all OTP, EWT and
ghost metrics were `null`. No stop arrival was interpolated from this single
snapshot, which is expected: bracketing consecutive positions is required.

## Still required before any public reliability score

1. Run the real scheduled collection for at least 14 consecutive days and inspect
   capture times, gaps, HTTP failures, merged Seremban completeness and per-feed
   coverage.
2. Compare exact/normalized/unmatched diagnostics per operator and decide whether
   unmatched totals reflect feed defects or our reconciliation approach.
3. Review bboxes from static stop extents; do not treat widening boxes to pass a
   smoke sample as a validated service boundary.
4. Calibrate EWT headway groups, minimum matched arrivals and minimum headway
   counts with reviewers. The initial values are deliberately provisional.
5. Review whether dwell time, loops, direction-specific shapes and late-night
   service-day rollover need additional estimators before labels other than
   "candidate" are used.

No live check is part of the offline unit suite, so CI remains deterministic.
