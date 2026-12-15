import rawFeeds from "./feeds.json";

/** Service entry from config/feeds.json (copied into src/config so the static build is self-contained). */
export interface ServiceConfig {
  id: string;
  name: string;
  city: string;
  region: string;
  mode: string;
  static_url: string;
  static_urls?: string[];
  realtime_urls: string[];
  static_only: boolean;
  bbox: [number, number, number, number];
  bbox_provenance: string;
  trip_id_strategy: string;
  attribution: string;
}

export interface ApiConfig {
  base_url: string;
  requests_per_minute: number;
  min_request_interval_seconds: number;
  stale_after_seconds: number;
  future_skew_seconds: number;
  arrival_radius_meters: number;
  otp_early_seconds: number;
  otp_late_seconds: number;
  high_frequency_headway_seconds: number;
  minimum_sampling_coverage: number;
  minimum_ewt_headways: number;
}

export interface FeedsConfig {
  schema_version: string;
  timezone: string;
  source: {
    name: string;
    documentation: string;
    licence: string;
    attribution: string;
  };
  api: ApiConfig;
  services: ServiceConfig[];
}

export const feedsConfig = rawFeeds as unknown as FeedsConfig;
export const services = feedsConfig.services;
export const apiConfig = feedsConfig.api;

export const DEFAULT_SERVICE_ID = "rapid-bus-kl";

/** A service is live only when the registry gives it at least one realtime URL and does not mark it static-only. */
export function isLiveService(service: ServiceConfig): boolean {
  return !service.static_only && service.realtime_urls.length > 0;
}

export const liveServices = services.filter(isLiveService);

export function getServiceById(id: string | null | undefined): ServiceConfig | undefined {
  if (!id) return undefined;
  return services.find((service) => service.id === id);
}

/** Short, human-friendly service name for headings (the registry appends a note to Rapid Rail's name). */
export function serviceDisplayName(service: ServiceConfig): string {
  return service.name.replace(/\s*\(schedules only\)\s*/i, "").trim();
}

export function modeLabel(mode: string): string {
  switch (mode.toUpperCase()) {
    case "RAIL":
      return "Rail";
    case "BUS":
      return "Bus";
    default:
      return mode.toLowerCase();
  }
}

const GROUP_ORDER = [
  "Rail",
  "Klang Valley",
  "Penang",
  "Northern corridor",
  "East Coast",
  "Southern corridor",
  "East Malaysia",
] as const;

export type ServiceGroupTitle = (typeof GROUP_ORDER)[number];

/** Editorial grouping for the network index. Purely presentational — all 14 registry services are kept. */
export function serviceGroup(service: ServiceConfig): ServiceGroupTitle {
  if (service.mode.toUpperCase() === "RAIL") return "Rail";
  switch (service.region) {
    case "Klang Valley":
    case "Kuala Lumpur":
      return "Klang Valley";
    case "Penang":
      return "Penang";
    case "Perlis":
    case "Kedah":
    case "Perak":
      return "Northern corridor";
    case "Kelantan":
    case "Terengganu":
      return "East Coast";
    case "Negeri Sembilan":
    case "Melaka":
    case "Johor":
      return "Southern corridor";
    case "Sarawak":
    case "Sabah":
    case "Labuan":
      return "East Malaysia";
    default:
      return "Southern corridor";
  }
}

export interface ServiceGroup {
  title: ServiceGroupTitle;
  services: ServiceConfig[];
}

export function groupedServices(list: ServiceConfig[] = services): ServiceGroup[] {
  const groups: ServiceGroup[] = GROUP_ORDER.map((title) => ({ title, services: [] }));
  for (const service of list) {
    const title = serviceGroup(service);
    const group = groups.find((item) => item.title === title);
    if (group) group.services.push(service);
  }
  return groups.filter((group) => group.services.length > 0);
}
