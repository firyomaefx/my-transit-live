import type { FeedSnapshot, VehicleObservation } from "./types";

export interface FreshnessThresholds {
  staleAfterSeconds: number;
  futureSkewSeconds: number;
}

function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

/**
 * Re-evaluate timestamp-dependent quality flags at a later wall-clock time.
 * The snapshot's original fetch-time values are preserved until a threshold is
 * actually crossed, at which point stale/eligible stats update too. This keeps
 * a last-good snapshot honest if automatic refreshes start failing.
 */
export function refreshSnapshotFreshness(
  snapshot: FeedSnapshot,
  nowSeconds: number,
  thresholds: FreshnessThresholds,
): FeedSnapshot {
  let changed = false;

  const vehicles: VehicleObservation[] = snapshot.vehicles.map((vehicle) => {
    const baseFlags = vehicle.quality_flags.filter(
      (flag) => flag !== "stale_timestamp" && flag !== "future_timestamp",
    );
    let isStale: boolean;
    let isFuture = false;

    if (vehicle.vehicle_timestamp === null) {
      isStale = true;
      baseFlags.push("stale_timestamp");
    } else {
      const age = nowSeconds - vehicle.vehicle_timestamp;
      isStale = age > thresholds.staleAfterSeconds;
      isFuture = age < -thresholds.futureSkewSeconds;
      if (isStale) baseFlags.push("stale_timestamp");
      if (isFuture) baseFlags.push("future_timestamp");
    }

    const flags = Array.from(new Set(baseFlags)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const isEligible = vehicle.is_valid_geo && !isStale && !isFuture;
    const isUnchanged =
      isStale === vehicle.is_stale &&
      isEligible === vehicle.is_eligible &&
      arraysEqual(flags, vehicle.quality_flags);

    if (isUnchanged) return vehicle;

    changed = true;
    return {
      ...vehicle,
      is_stale: isStale,
      is_eligible: isEligible,
      quality_flags: flags,
    };
  });

  if (!changed) return snapshot;

  return {
    ...snapshot,
    vehicles,
    stats: {
      ...snapshot.stats,
      stale: vehicles.filter((vehicle) => vehicle.is_stale).length,
      eligible: vehicles.filter((vehicle) => vehicle.is_eligible).length,
    },
  };
}
