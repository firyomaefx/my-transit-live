/** Load and validate the canonical feed registry. */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

import { ConfigurationError, FeedNotFoundError } from "./errors.js";

export type BBoxTuple = readonly [minLon: number, minLat: number, maxLon: number, maxLat: number];

export interface Service {
  readonly id: string;
  readonly name: string;
  readonly city: string;
  readonly region: string;
  readonly mode: string;
  readonly static_urls: readonly string[];
  readonly realtime_urls: readonly string[];
  readonly static_only: boolean;
  readonly bbox: BBoxTuple | null;
  readonly bbox_provenance: string;
  readonly trip_id_strategy: string;
  readonly attribution: string;
  /** True only when the service has a supported realtime feed. */
  readonly has_realtime: boolean;
  readonly hasRealtime: boolean;
}

export interface ApiSettings {
  readonly base_url: string;
  readonly requests_per_minute: number;
  readonly min_request_interval_seconds: number;
  readonly stale_after_seconds: number;
  readonly future_skew_seconds: number;
  readonly arrival_radius_meters: number;
  readonly otp_early_seconds: number;
  readonly otp_late_seconds: number;
  readonly high_frequency_headway_seconds: number;
  readonly minimum_sampling_coverage: number;
  readonly minimum_ewt_headways: number;
}

export type EndpointPair = readonly [feedId: string, url: string];

export interface ServiceDict {
  id: string;
  name: string;
  city: string;
  region: string;
  mode: string;
  static_urls: string[];
  realtime_urls: string[];
  static_only: boolean;
  bbox: [number, number, number, number] | null;
  bbox_provenance: string;
  trip_id_strategy: string;
  attribution: string;
}

export interface RegistryDict {
  schema_version: string;
  timezone: string;
  source: Record<string, unknown>;
  api: ApiSettings;
  services: ServiceDict[];
}

export interface Registry {
  readonly schema_version: string;
  readonly timezone: string;
  readonly source: Readonly<Record<string, unknown>>;
  readonly api: ApiSettings;
  readonly services: readonly Service[];
  get(serviceId: string): Service;
  realtime_services(): Service[];
  static_services(): Service[];
  realtime_endpoints(): EndpointPair[];
  static_endpoints(): EndpointPair[];
  to_dict(): RegistryDict;
  /** camelCase aliases for ergonomic TypeScript callers. */
  realtimeServices(): Service[];
  staticServices(): Service[];
  realtimeEndpoints(): EndpointPair[];
  staticEndpoints(): EndpointPair[];
  toDict(): RegistryDict;
}

const ApiSettingsSchema = z.object({
  base_url: z.string(),
  requests_per_minute: z.number().int(),
  min_request_interval_seconds: z.number().finite(),
  stale_after_seconds: z.number().int(),
  future_skew_seconds: z.number().int(),
  arrival_radius_meters: z.number().finite(),
  otp_early_seconds: z.number().int(),
  otp_late_seconds: z.number().int(),
  high_frequency_headway_seconds: z.number().int(),
  minimum_sampling_coverage: z.number().finite(),
  minimum_ewt_headways: z.number().int(),
});

const ServiceInputSchema = z.looseObject({
  id: z.unknown().optional(),
  name: z.unknown().optional(),
  city: z.unknown().optional(),
  region: z.unknown().optional(),
  mode: z.unknown().optional(),
  static_url: z.unknown().optional(),
  static_urls: z.unknown().optional(),
  realtime_urls: z.unknown().optional(),
  static_only: z.unknown().optional(),
  bbox: z.unknown().optional(),
  bbox_provenance: z.unknown().optional(),
  trip_id_strategy: z.unknown().optional(),
  attribution: z.unknown().optional(),
});

const RegistryInputSchema = z.looseObject({
  schema_version: z.unknown().optional(),
  timezone: z.unknown().optional(),
  source: z.unknown().optional(),
  api: z.unknown(),
  services: z.unknown(),
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireCondition(condition: unknown, message: string): asserts condition {
  if (!condition) throw new ConfigurationError(message);
}

function stringList(value: unknown, label: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new ConfigurationError(`${label} must be an array of strings`);
  }
  return value.map((item, index) => {
    if (typeof item !== "string") {
      throw new ConfigurationError(`${label}[${index}] must be a string`);
    }
    return item;
  });
}

function parseBBox(raw: unknown, id: string): BBoxTuple | null {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) {
    throw new ConfigurationError(`${id}: bbox needs four coordinates`);
  }
  const parsed = raw.map((value) => {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new ConfigurationError(`${id}: bbox needs four numeric coordinates`);
    }
    return value;
  });
  requireCondition(parsed.length === 4, `${id}: bbox needs four coordinates`);
  const minLon = parsed[0] as number;
  const minLat = parsed[1] as number;
  const maxLon = parsed[2] as number;
  const maxLat = parsed[3] as number;
  requireCondition(
    -180 <= minLon && minLon < maxLon && maxLon <= 180,
    `${id}: invalid longitude bounds`,
  );
  requireCondition(
    -90 <= minLat && minLat < maxLat && maxLat <= 90,
    `${id}: invalid latitude bounds`,
  );
  return [minLon, minLat, maxLon, maxLat] as const;
}

function optionalString(value: unknown, fallback: string): string {
  return value === undefined || value === null ? fallback : String(value);
}

function parseService(raw: unknown): Service {
  if (!isRecord(raw)) {
    throw new ConfigurationError("Invalid service entry: expected an object");
  }
  const parsed = ServiceInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ConfigurationError(`Invalid service entry: ${parsed.error.message}`);
  }
  const entry = parsed.data;
  const id = entry.id;
  try {
    requireCondition(typeof id === "string" && id.length > 0, "service is missing an id");
    requireCondition(
      typeof entry.name === "string" && entry.name.length > 0,
      `${id}: service is missing a name`,
    );
    const bbox = parseBBox(entry.bbox, id);

    let staticUrls: string[];
    if (Array.isArray(entry.static_urls) && entry.static_urls.length > 0) {
      staticUrls = stringList(entry.static_urls, `${id}: static_urls`);
    } else if (typeof entry.static_url === "string" && entry.static_url.length > 0) {
      staticUrls = [entry.static_url];
    } else {
      staticUrls = [];
    }
    requireCondition(staticUrls.length > 0, `${id}: service has no static URL`);

    const realtimeUrls = stringList(entry.realtime_urls, `${id}: realtime_urls`);
    const staticOnly = Boolean(entry.static_only ?? false);
    requireCondition(
      realtimeUrls.length > 0 || staticOnly,
      `${id}: realtime_urls is empty without static_only`,
    );

    const hasRealtime = realtimeUrls.length > 0 && !staticOnly;
    const service: Service = {
      id,
      name: entry.name,
      city: optionalString(entry.city, ""),
      region: optionalString(entry.region, ""),
      mode: optionalString(entry.mode, "UNKNOWN"),
      static_urls: Object.freeze(staticUrls),
      realtime_urls: Object.freeze(realtimeUrls),
      static_only: staticOnly,
      bbox,
      bbox_provenance: optionalString(entry.bbox_provenance, ""),
      trip_id_strategy: optionalString(entry.trip_id_strategy, "exact_then_prefix"),
      attribution: optionalString(entry.attribution, ""),
      has_realtime: hasRealtime,
      hasRealtime,
    };
    return Object.freeze(service);
  } catch (error) {
    if (error instanceof ConfigurationError) throw error;
    throw new ConfigurationError(`Invalid service entry: ${String(error)}`);
  }
}

/** Return a stable endpoint name such as rapid-bus-kl or mybas-seremban-a. */
export function endpointIdFromUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch (error) {
    // Python's urlparse accepts relative references; keep that behavior.
    const match = /^([^?#]*)(?:\?([^#]*))?/.exec(url);
    const rawPath = match?.[1] ?? "";
    const query = match?.[2] ?? "";
    const category = new URLSearchParams(query).get("category");
    if (category) return category;
    const parts = rawPath.split("/").filter((part) => part.length > 0);
    if (parts.length === 0) {
      throw new ConfigurationError(`Endpoint URL has no identifier: ${url}`, { cause: error });
    }
    return decodePathPart(parts[parts.length - 1] as string);
  }
  const category = parsed.searchParams.get("category");
  if (category) return category;
  const parts = parsed.pathname.split("/").filter((part) => part.length > 0);
  if (parts.length === 0) {
    throw new ConfigurationError(`Endpoint URL has no identifier: ${url}`);
  }
  return decodePathPart(parts[parts.length - 1] as string);
}

function decodePathPart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Alias matching the Python helper name. */
export const endpoint_id_from_url = endpointIdFromUrl;

function parseApi(rawApi: unknown): ApiSettings {
  if (!isRecord(rawApi)) {
    throw new ConfigurationError("Invalid registry: api must be an object");
  }
  const missing = Object.keys(ApiSettingsSchema.shape).filter((key) => !(key in rawApi));
  if (missing.length > 0) {
    throw new ConfigurationError(`Invalid registry: api is missing ${missing.join(", ")}`);
  }
  const parsed = ApiSettingsSchema.safeParse(rawApi);
  if (!parsed.success) {
    throw new ConfigurationError(`Invalid registry: ${parsed.error.message}`);
  }
  return Object.freeze({ ...parsed.data });
}

/** Validate a decoded registry payload without touching the filesystem. */
export function parseRegistry(payload: unknown): Registry {
  const parsed = RegistryInputSchema.safeParse(payload);
  if (!parsed.success) {
    throw new ConfigurationError(`Invalid registry: ${parsed.error.message}`);
  }
  const data = parsed.data;
  try {
    const api = parseApi(data.api);
    if (!Array.isArray(data.services)) {
      throw new ConfigurationError("Invalid registry: services must be an array");
    }
    const services = Object.freeze(data.services.map(parseService));
    requireCondition(services.length > 0, "registry has no services");
    const ids = services.map((service) => service.id);
    requireCondition(
      new Set(ids).size === ids.length,
      "service ids must be unique",
    );
    const schemaVersion = optionalString(data.schema_version, "");
    const timezone = optionalString(data.timezone, "Asia/Kuala_Lumpur");
    const source = isRecord(data.source) ? { ...data.source } : {};

    const registry: Registry = {
      schema_version: schemaVersion,
      timezone,
      source: Object.freeze(source),
      api,
      services,
      get(serviceId: string): Service {
        const found = services.find((service) => service.id === serviceId);
        if (!found) throw new FeedNotFoundError(`Unknown feed '${serviceId}'`);
        return found;
      },
      realtime_services(): Service[] {
        return services.filter((service) => service.has_realtime);
      },
      static_services(): Service[] {
        return services.filter((service) => service.static_urls.length > 0);
      },
      realtime_endpoints(): EndpointPair[] {
        return services.flatMap((service) =>
          service.realtime_urls.map((url) => [service.id, url] as const),
        );
      },
      static_endpoints(): EndpointPair[] {
        return services.flatMap((service) =>
          service.static_urls.map((url) => [service.id, url] as const),
        );
      },
      to_dict(): RegistryDict {
        return {
          schema_version: schemaVersion,
          timezone,
          source: { ...source },
          api: { ...api },
          services: services.map((service) => ({
            id: service.id,
            name: service.name,
            city: service.city,
            region: service.region,
            mode: service.mode,
            static_urls: [...service.static_urls],
            realtime_urls: [...service.realtime_urls],
            static_only: service.static_only,
            bbox: service.bbox ? [...service.bbox] as [number, number, number, number] : null,
            bbox_provenance: service.bbox_provenance,
            trip_id_strategy: service.trip_id_strategy,
            attribution: service.attribution,
          })),
        };
      },
      realtimeServices(): Service[] {
        return registry.realtime_services();
      },
      staticServices(): Service[] {
        return registry.static_services();
      },
      realtimeEndpoints(): EndpointPair[] {
        return registry.realtime_endpoints();
      },
      staticEndpoints(): EndpointPair[] {
        return registry.static_endpoints();
      },
      toDict(): RegistryDict {
        return registry.to_dict();
      },
    };
    return Object.freeze(registry);
  } catch (error) {
    if (error instanceof ConfigurationError) throw error;
    throw new ConfigurationError(`Invalid registry: ${String(error)}`, { cause: error });
  }
}

export const parse_registry = parseRegistry;

function moduleDir(): string {
  return path.dirname(fileURLToPath(import.meta.url));
}

/** Candidate registry files, in the same order as the Python SDK fallback. */
export function registryPathCandidates(): string[] {
  const here = moduleDir();
  return [
    path.resolve(here, "../../../config/feeds.json"),
    path.resolve(here, "../config/feeds.json"),
    path.resolve(here, "../_bundled_feeds.json"),
    path.resolve(here, "../_registry/feeds.json"),
  ];
}

/** Resolve the default registry path or return null if none exists. */
export function defaultRegistryPath(): string | null {
  const env = process.env.MY_TRANSIT_LIVE_CONFIG;
  if (env) return path.resolve(env.replace(/^~(?=$|[\\/])/, homedir()));
  for (const candidate of registryPathCandidates()) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** Load and validate the canonical registry from disk. */
export function loadRegistry(filePath?: string): Registry {
  let chosen: string | null;
  if (filePath !== undefined) {
    chosen = path.resolve(filePath.replace(/^~(?=$|[\\/])/, homedir()));
  } else {
    chosen = defaultRegistryPath();
  }
  if (chosen === null) {
    throw new ConfigurationError(
      "Could not locate feeds.json. Pass path= or set MY_TRANSIT_LIVE_CONFIG.",
    );
  }
  if (!existsSync(chosen)) {
    throw new ConfigurationError(
      `Could not locate feeds.json. Pass path= or set MY_TRANSIT_LIVE_CONFIG.`,
    );
  }
  let payload: unknown;
  try {
    payload = JSON.parse(readFileSync(chosen, "utf8")) as unknown;
  } catch (error) {
    throw new ConfigurationError(`Could not read registry at ${chosen}: ${String(error)}`, {
      cause: error,
    });
  }
  return parseRegistry(payload);
}

export const load_registry = loadRegistry;
