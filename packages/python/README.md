# my-transit-live (Python)

Typed access to Malaysia's public GTFS-Realtime feeds, with schedule matching and
data-quality flags that keep unreliable GPS out of downstream calculations.

```python
from my_transit_live import TransitClient

client = TransitClient()
snapshot = client.get_vehicle_positions("rapid-bus-kl", reconcile=True)
for vehicle in snapshot.vehicles:
    if vehicle.is_eligible:
        print(vehicle.vehicle_label, vehicle.lat, vehicle.lon, vehicle.trip_id)
```

`AsyncTransitClient` exposes the same methods inside async applications and shares
one serialized request limiter. `refresh_static(feed_id)` refreshes the local
schedule cache before reconciliation. The default cache is
`~/.cache/my-transit-live`; override it with `GTFSCache(root=...)`.

`snapshot.vehicles` includes flagged records for observability. Use
`is_eligible` (or `to_geojson(snapshot)`) to consume only current, in-bounds
observations. Missing timestamps are conservatively stale and ineligible.

Data sourced from data.gov.my is CC BY 4.0; see the repository attribution and
methodology documentation. Code is MIT.
