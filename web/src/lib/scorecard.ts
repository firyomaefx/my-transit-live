import { formatPercentFromRatio } from "./formatting";

/**
 * The dashboard treats /data/index.json as optional evidence.
 * Documented shape (all fields except services array are optional):
 * {
 *   schema_version, generated_at, status: "empty"|"insufficient"|"partial"|"available",
 *   message, services: [
 *     { id, name?, status: "measured"|"insufficient"|"pending", reason?, observed_days?,
 *       metrics: [{ id, label?, value, display?, unit?, hint?, sufficient? }] }
 *   ]
 * }
 * The reader is deliberately tolerant of a few common aliases, and never
 * turns absent or insufficient data into a score.
 */

export type OverallScorecardStatus = "empty" | "insufficient" | "partial" | "available";
export type ScorecardServiceStatus = "measured" | "insufficient";

export interface ScorecardMetric {
  id: string;
  label: string;
  display: string;
  hint: string | null;
}

export interface ScorecardService {
  id: string;
  name: string;
  status: ScorecardServiceStatus;
  reason: string | null;
  observedDays: number | null;
  metrics: ScorecardMetric[];
}

export interface ScorecardView {
  schemaVersion: string | null;
  generatedAt: string | null;
  status: OverallScorecardStatus;
  message: string | null;
  services: ScorecardService[];
  measuredCount: number;
  insufficientCount: number;
}

export class ScorecardFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScorecardFormatError";
  }
}

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pickString(record: UnknownRecord, keys: string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return null;
}

function pickNumber(record: UnknownRecord, keys: string[]): number | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
      return Number(value);
    }
  }
  return null;
}

function humanizeId(id: string): string {
  return id
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase())
    .replace(/\bOtp\b/g, "OTP")
    .replace(/\bEwt\b/g, "EWT")
    .replace(/\bGtfs\b/g, "GTFS")
    .replace(/\bApi\b/g, "API");
}

function isRatioLike(id: string, unit: string | null): boolean {
  const hint = `${id} ${unit ?? ""}`.toLowerCase();
  return /(%|percent|ratio|fraction|rate|coverage|adherence|\botp\b|share)/.test(hint);
}

function formatMetricValue(id: string, rawValue: unknown, unit: string | null, explicitDisplay: string | null): string {
  if (explicitDisplay) return explicitDisplay;
  if (typeof rawValue === "string" && rawValue.trim() !== "") return rawValue.trim();
  if (typeof rawValue !== "number" || !Number.isFinite(rawValue)) return "—";

  const normalizedUnit = unit?.trim().toLowerCase() ?? "";
  if (normalizedUnit === "%" || normalizedUnit === "percent" || normalizedUnit === "percentage") {
    // Producers sometimes store percentages as 0–1 fractions. Values above 1 are already percent.
    if (rawValue >= 0 && rawValue <= 1) return formatPercentFromRatio(rawValue);
    return `${Number.isInteger(rawValue) ? rawValue : rawValue.toFixed(1)}%`;
  }
  if (normalizedUnit === "ratio" || normalizedUnit === "fraction") {
    if (rawValue >= 0 && rawValue <= 1) return formatPercentFromRatio(rawValue);
    return `${rawValue}`;
  }
  if (isRatioLike(id, unit) && rawValue >= 0 && rawValue <= 1) {
    return formatPercentFromRatio(rawValue);
  }
  if (normalizedUnit === "seconds" || normalizedUnit === "second" || normalizedUnit === "s") {
    return `${Number.isInteger(rawValue) ? rawValue : rawValue.toFixed(1)} s`;
  }
  if (normalizedUnit === "meters" || normalizedUnit === "metres" || normalizedUnit === "m") {
    return `${Number.isInteger(rawValue) ? rawValue : rawValue.toFixed(0)} m`;
  }
  if (normalizedUnit) {
    return `${Number.isInteger(rawValue) ? rawValue : rawValue.toFixed(2)} ${unit}`;
  }
  return Number.isInteger(rawValue) ? String(rawValue) : String(Math.round(rawValue * 100) / 100);
}

function normalizeMetric(key: string | null, raw: unknown): ScorecardMetric | null {
  if (isRecord(raw)) {
    const id = pickString(raw, ["id", "key", "metric", "name"]) ?? key;
    if (!id) return null;
    const value =
      raw.value ?? raw.actual ?? raw.measured ?? raw.result ?? raw.display ?? raw.formatted ?? null;
    if (value === null || value === undefined || value === "") return null;
    if (raw.sufficient === false || raw.measured === false || raw.insufficient === true) return null;
    const label = pickString(raw, ["label", "title", "name"]) ?? humanizeId(id);
    const unit = pickString(raw, ["unit", "units", "suffix"]);
    const display = pickString(raw, ["display", "formatted", "text"]);
    const hint = pickString(raw, ["hint", "description", "note", "methodology"]);
    return { id, label, display: formatMetricValue(id, value, unit, display), hint };
  }
  if (key === null) return null;
  if (typeof raw !== "number" && typeof raw !== "string") return null;
  if (raw === "") return null;
  return {
    id: key,
    label: humanizeId(key),
    display: formatMetricValue(key, raw, null, null),
    hint: null,
  };
}

function normalizeMetrics(rawMetrics: unknown): ScorecardMetric[] {
  if (Array.isArray(rawMetrics)) {
    return rawMetrics
      .map((item) => normalizeMetric(null, item))
      .filter((metric): metric is ScorecardMetric => metric !== null);
  }
  if (isRecord(rawMetrics)) {
    return Object.entries(rawMetrics)
      .map(([key, value]) => normalizeMetric(key, value))
      .filter((metric): metric is ScorecardMetric => metric !== null);
  }
  return [];
}

function serviceNameFromConfig(id: string, lookup: Map<string, string>): string {
  return lookup.get(id) ?? humanizeId(id);
}

function normalizeService(
  raw: unknown,
  key: string | null,
  nameLookup: Map<string, string>,
): ScorecardService | null {
  if (!isRecord(raw)) return null;
  const id = pickString(raw, ["id", "service_id", "serviceId", "service"]) ?? key;
  if (!id) return null;

  const rawStatus = (pickString(raw, ["status", "state", "evidence_status"]) ?? "").toLowerCase();
  const metrics = normalizeMetrics(raw.metrics ?? raw.values ?? raw.measures);
  const explicitlyInsufficient =
    raw.sufficient === false ||
    raw.measured === false ||
    raw.insufficient === true ||
    ["insufficient", "pending", "empty", "collecting", "not_ready", "unavailable"].includes(rawStatus);
  const explicitlyMeasured =
    !explicitlyInsufficient && (raw.sufficient === true || raw.measured === true || ["measured", "available", "ok", "published", "ready", "scored"].includes(rawStatus));

  const status: ScorecardServiceStatus =
    metrics.length > 0 && !explicitlyInsufficient ? "measured" : explicitlyMeasured && metrics.length > 0 ? "measured" : "insufficient";

  const reason =
    pickString(raw, ["reason", "note", "message", "status_reason"]) ??
    (status === "insufficient" ? "Not enough measured evidence yet." : null);
  const observedDays = pickNumber(raw, ["observed_days", "observedDays", "days_observed", "window_days"]);

  return {
    id,
    name: pickString(raw, ["name", "service_name", "serviceName"]) ?? serviceNameFromConfig(id, nameLookup),
    status,
    reason,
    observedDays: observedDays !== null && observedDays >= 0 ? observedDays : null,
    metrics: status === "measured" ? metrics : [],
  };
}

/**
 * Parse the static scorecard index without inventing anything missing.
 * Throws ScorecardFormatError only when the document is not scorecard-shaped.
 */
export function parseScorecard(payload: unknown, serviceNames: Map<string, string> = new Map()): ScorecardView {
  if (!isRecord(payload)) {
    throw new ScorecardFormatError("The scorecard index must be a JSON object.");
  }

  const rawServices = payload.services;
  if (rawServices !== undefined && rawServices !== null && !Array.isArray(rawServices) && !isRecord(rawServices)) {
    throw new ScorecardFormatError("The scorecard 'services' field must be an array or object.");
  }

  const normalizedServices: ScorecardService[] = [];
  if (Array.isArray(rawServices)) {
    rawServices.forEach((entry) => {
      const service = normalizeService(entry, null, serviceNames);
      if (service) normalizedServices.push(service);
    });
  } else if (isRecord(rawServices)) {
    for (const [key, entry] of Object.entries(rawServices)) {
      const service = normalizeService(entry, key, serviceNames);
      if (service) normalizedServices.push(service);
    }
  }

  const measuredCount = normalizedServices.filter((service) => service.status === "measured").length;
  const insufficientCount = normalizedServices.filter((service) => service.status === "insufficient").length;

  const rawStatus = (pickString(payload, ["status", "state"]) ?? "").toLowerCase();
  let status: OverallScorecardStatus;
  if (measuredCount > 0) {
    status = rawStatus === "partial" || insufficientCount > 0 ? "partial" : "available";
  } else if (rawStatus === "insufficient" || normalizedServices.length > 0) {
    status = "insufficient";
  } else {
    status = "empty";
  }

  const generatedAt = pickString(payload, ["generated_at", "generatedAt", "updated_at", "published_at"]);
  const message = pickString(payload, ["message", "note", "description"]);

  return {
    schemaVersion: pickString(payload, ["schema_version", "schemaVersion"]),
    generatedAt,
    status,
    message,
    services: normalizedServices,
    measuredCount,
    insufficientCount,
  };
}

export function hasScorecardEvidence(view: ScorecardView): boolean {
  return view.measuredCount > 0;
}
