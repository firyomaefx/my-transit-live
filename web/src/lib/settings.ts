/**
 * Resolve a runtime public-file path against Vite's BASE_URL.
 * Examples: joinBasePath("data/index.json") ->
 *   base "./"             -> "./data/index.json"
 *   base "/"              -> "/data/index.json"
 *   base "/my-transit-live/" -> "/my-transit-live/data/index.json"
 * Never hard-code a root-absolute public URL: GitHub Pages project sites live
 * under VITE_BASE_PATH and the data files must resolve beneath that base.
 */
export function joinBasePath(path: string, base: string = import.meta.env.BASE_URL): string {
  const cleanPath = path.replace(/^\/+/, "");
  const normalizedBase = base.endsWith("/") ? base : `${base}/`;
  return `${normalizedBase}${cleanPath}`;
}

/** Default keyless vector style (OpenFreeMap Liberty). Override with VITE_MAP_STYLE_URL. */
export const DEFAULT_MAP_STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";

/** Hard lower bound for automatic refresh, per the dashboard's rate-limit brief. */
export const MIN_REFRESH_INTERVAL_MS = 30_000;

/** Manual refresh obeys the same quiet-period guard as the automatic timer. */
export const MIN_MANUAL_GAP_MS = 30_000;

/** Conservative default: under data.gov.my's 4 requests/minute limit even for two-endpoint Seremban. */
export const DEFAULT_REFRESH_INTERVAL_MS = 45_000;

/** Per-endpoint network timeout. */
export const REQUEST_TIMEOUT_MS = 15_000;

/** Small pause between sequential endpoint requests for two-operator services such as Seremban. */
export const SEQUENTIAL_ENDPOINT_GAP_MS = 450;

/**
 * Accept only http(s) or root-relative style URLs. Anything else (javascript:, data:, garbage)
 * falls back to the keyless default, so a malformed env var can never break the map or inject code.
 */
export function resolveMapStyleUrl(raw: string | undefined | null): string {
  if (typeof raw !== "string") return DEFAULT_MAP_STYLE_URL;
  const value = raw.trim();
  if (!value) return DEFAULT_MAP_STYLE_URL;
  if (/^https?:\/\//i.test(value)) return value;
  if (value.startsWith("/") || value.startsWith("./") || value.startsWith("../")) return value;
  return DEFAULT_MAP_STYLE_URL;
}

/**
 * Parse a refresh interval from an env-style string and clamp it to >= 30s.
 * Invalid or missing values use the 45s default.
 */
export function resolveRefreshIntervalMs(raw: string | number | undefined | null): number {
  let value: number | null = null;
  if (typeof raw === "number") {
    value = raw;
  } else if (typeof raw === "string" && raw.trim() !== "") {
    const parsed = Number(raw);
    value = Number.isFinite(parsed) ? parsed : null;
  }
  if (value === null || !Number.isFinite(value) || value <= 0) return DEFAULT_REFRESH_INTERVAL_MS;
  return Math.max(MIN_REFRESH_INTERVAL_MS, Math.round(value));
}

export const mapStyleUrl = resolveMapStyleUrl(import.meta.env.VITE_MAP_STYLE_URL);
export const refreshIntervalMs = resolveRefreshIntervalMs(import.meta.env.VITE_REFRESH_INTERVAL_MS);
