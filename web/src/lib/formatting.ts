import type { VehicleObservation } from "./types";

export const MALAYSIA_TIME_ZONE = "Asia/Kuala_Lumpur";

export type Tone = "live" | "warn" | "danger" | "muted";

export interface VehicleStatus {
  tone: Tone;
  label: string;
  /** Human-readable secondary quality flags, in the order computed by the decoder. */
  flags: string[];
}

const FLAG_LABELS: Record<string, string> = {
  missing_timestamp: "No timestamp",
  stale_timestamp: "Stale timestamp",
  future_timestamp: "Timestamp ahead of check",
  outside_service_bbox: "Outside service area",
  unknown_service_bbox: "Unknown service area",
  missing_vehicle_id: "No vehicle ID",
};

export function flagLabel(flag: string): string {
  return FLAG_LABELS[flag] ?? flag.replace(/_/g, " ").replace(/^\w/, (letter) => letter.toUpperCase());
}

/** Primary status badge plus every flag as human-readable text. Color is never the only cue. */
export function describeVehicle(vehicle: VehicleObservation): VehicleStatus {
  const flags = vehicle.quality_flags.map(flagLabel);
  if (!vehicle.is_valid_geo) {
    return { tone: "danger", label: "Out of bounds", flags };
  }
  if (vehicle.quality_flags.includes("future_timestamp")) {
    return { tone: "warn", label: "Future timestamp", flags };
  }
  if (vehicle.is_stale) {
    return { tone: "warn", label: "Stale", flags };
  }
  if (vehicle.is_eligible) {
    return { tone: "live", label: "In service", flags };
  }
  return { tone: "muted", label: "Not eligible", flags };
}

const timeFormatNoSeconds = new Intl.DateTimeFormat("en-GB", {
  timeZone: MALAYSIA_TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const timeFormatWithSeconds = new Intl.DateTimeFormat("en-GB", {
  timeZone: MALAYSIA_TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

const dateTimeFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: MALAYSIA_TIME_ZONE,
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
  timeZoneName: "short",
});

/** Format a Unix timestamp (seconds) as Malaysian local time, always 24-hour ("MYT" = UTC+8, no DST). */
export function formatClock(unixSeconds: number | null | undefined, options: { seconds?: boolean } = {}): string {
  if (unixSeconds === null || unixSeconds === undefined || !Number.isFinite(unixSeconds)) return "—";
  const date = new Date(unixSeconds * 1000);
  const formatted = (options.seconds ? timeFormatWithSeconds : timeFormatNoSeconds).format(date);
  return `${formatted} MYT`;
}

/** Long, screen-reader/title friendly Malaysian date and time for a Unix timestamp in seconds. */
export function formatDateTime(unixSeconds: number | null | undefined): string {
  if (unixSeconds === null || unixSeconds === undefined || !Number.isFinite(unixSeconds)) return "Not available";
  try {
    return dateTimeFormat.format(new Date(unixSeconds * 1000));
  } catch {
    return new Date(unixSeconds * 1000).toISOString();
  }
}

/** Format an ISO-8601 string (for example a scorecard generated_at) in Malaysian time. */
export function formatIsoDateTime(iso: string | null | undefined): string {
  if (!iso) return "Not yet generated";
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return iso;
  return dateTimeFormat.format(new Date(time));
}

/** Compact, human relative age: "just now", "42s ago", "3m ago", "2h ago" or "in 2m" for future times. */
export function formatRelative(unixSeconds: number | null | undefined, nowMs: number): string {
  if (unixSeconds === null || unixSeconds === undefined || !Number.isFinite(unixSeconds)) return "No timestamp";
  const difference = Math.floor(nowMs / 1000) - unixSeconds;
  if (difference < 0) {
    const ahead = Math.abs(difference);
    if (ahead < 3) return "just now";
    if (ahead < 60) return `in ${ahead}s`;
    if (ahead < 3600) return `in ${Math.floor(ahead / 60)}m`;
    if (ahead < 86400) return `in ${Math.floor(ahead / 3600)}h`;
    return `in ${Math.floor(ahead / 86400)}d`;
  }
  if (difference < 5) return "just now";
  if (difference < 60) return `${difference}s ago`;
  if (difference < 3600) return `${Math.floor(difference / 60)}m ago`;
  if (difference < 86400) return `${Math.floor(difference / 3600)}h ago`;
  return `${Math.floor(difference / 86400)}d ago`;
}

/** Latitude/longitude with hemisphere letters; four decimals is roughly 11 m — enough to read, not overclaim precision. */
export function formatCoordinates(lat: number, lon: number): string {
  const latPart = `${Math.abs(lat).toFixed(4)}°${lat >= 0 ? "N" : "S"}`;
  const lonPart = `${Math.abs(lon).toFixed(4)}°${lon >= 0 ? "E" : "W"}`;
  return `${latPart}, ${lonPart}`;
}

/** GTFS-Realtime Position.speed is metres per second; display a friendly km/h value. */
export function formatSpeed(speedMetersPerSecond: number | null): string {
  if (speedMetersPerSecond === null || !Number.isFinite(speedMetersPerSecond)) return "—";
  return `${Math.round(speedMetersPerSecond * 3.6)} km/h`;
}

export function formatBearing(bearing: number | null): string {
  if (bearing === null || !Number.isFinite(bearing)) return "—";
  const normalized = ((bearing % 360) + 360) % 360;
  return `${Math.round(normalized)}°`;
}

/** Format the configured refresh interval for people: "45 seconds", "1 minute", "2 minutes". */
export function formatInterval(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} seconds`;
  const minutes = Math.round((seconds / 60) * 10) / 10;
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

/** Format seconds ago as "2 minutes" for threshold copy. */
export function formatDurationShort(seconds: number): string {
  if (seconds < 60) return `${seconds} seconds`;
  const minutes = seconds / 60;
  const text = Number.isInteger(minutes) ? String(minutes) : minutes.toFixed(1);
  return `${text} minute${minutes === 1 ? "" : "s"}`;
}

export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function formatPercentFromRatio(ratio: number): string {
  const percent = ratio * 100;
  return `${Number.isInteger(percent) ? percent.toFixed(0) : percent.toFixed(1)}%`;
}
