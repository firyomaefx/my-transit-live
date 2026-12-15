import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAP_STYLE_URL,
  DEFAULT_REFRESH_INTERVAL_MS,
  MIN_REFRESH_INTERVAL_MS,
  resolveMapStyleUrl,
  resolveRefreshIntervalMs,
} from "../lib/settings";
import {
  feedsConfig,
  getServiceById,
  groupedServices,
  isLiveService,
  liveServices,
  serviceDisplayName,
  services,
} from "../config/feeds";

describe("feed registry", () => {
  it("contains 14 logical services and exactly 13 live realtime services", () => {
    expect(services).toHaveLength(14);
    expect(liveServices).toHaveLength(13);
    expect(new Set(services.map((service) => service.id)).size).toBe(14);
  });

  it("marks rapid-rail-kl as static-only with no realtime URLs", () => {
    const rapidRail = getServiceById("rapid-rail-kl");
    expect(rapidRail).toBeDefined();
    expect(rapidRail?.static_only).toBe(true);
    expect(rapidRail?.realtime_urls).toEqual([]);
    expect(isLiveService(rapidRail!)).toBe(false);
    expect(liveServices.some((service) => service.id === "rapid-rail-kl")).toBe(false);
    expect(serviceDisplayName(rapidRail!)).toBe("Rapid Rail KL");
  });

  it("has realtime URLs for every live service and a valid bbox for all", () => {
    for (const service of services) {
      expect(service.bbox).toHaveLength(4);
      const [minLon, minLat, maxLon, maxLat] = service.bbox;
      expect(minLon).toBeLessThan(maxLon);
      expect(minLat).toBeLessThan(maxLat);
      if (isLiveService(service)) {
        expect(service.realtime_urls.length).toBeGreaterThan(0);
        expect(service.realtime_urls.every((url) => url.startsWith("https://api.data.gov.my/"))).toBe(true);
      }
    }
  });

  it("keeps Seremban's two operator endpoints in registry order", () => {
    const seremban = getServiceById("mybas-seremban");
    expect(seremban?.realtime_urls).toEqual([
      "https://api.data.gov.my/gtfs-realtime/vehicle-position/mybas-seremban-a",
      "https://api.data.gov.my/gtfs-realtime/vehicle-position/mybas-seremban-b",
    ]);
    expect(seremban?.static_urls).toHaveLength(2);
    expect(seremban?.city).toBe("Seremban");
  });

  it("groups all services without dropping any", () => {
    const groups = groupedServices();
    const groupedIds = groups.flatMap((group) => group.services.map((service) => service.id));
    expect(groupedIds).toHaveLength(14);
    expect(new Set(groupedIds)).toEqual(new Set(services.map((service) => service.id)));
    expect(groups[0].title).toBe("Rail");
    expect(groups[0].services.map((service) => service.id)).toEqual(["ktmb", "rapid-rail-kl"]);
  });

  it("carries source, licence and quality thresholds from config", () => {
    expect(feedsConfig.timezone).toBe("Asia/Kuala_Lumpur");
    expect(feedsConfig.source.name).toBe("data.gov.my Open API");
    expect(feedsConfig.source.licence).toContain("CC BY");
    expect(feedsConfig.api.stale_after_seconds).toBe(120);
    expect(feedsConfig.api.future_skew_seconds).toBe(60);
    expect(feedsConfig.api.requests_per_minute).toBe(4);
  });
});

describe("web settings", () => {
  it("defaults to a keyless MapLibre style and accepts safe overrides", () => {
    expect(resolveMapStyleUrl(undefined)).toBe(DEFAULT_MAP_STYLE_URL);
    expect(resolveMapStyleUrl("")).toBe(DEFAULT_MAP_STYLE_URL);
    expect(resolveMapStyleUrl("https://example.test/style.json")).toBe("https://example.test/style.json");
    expect(resolveMapStyleUrl("http://localhost:8080/style.json")).toBe("http://localhost:8080/style.json");
    expect(resolveMapStyleUrl("/maps/style.json")).toBe("/maps/style.json");
    expect(resolveMapStyleUrl("javascript:alert(1)")).toBe(DEFAULT_MAP_STYLE_URL);
    expect(resolveMapStyleUrl("data:text/plain,bad")).toBe(DEFAULT_MAP_STYLE_URL);
  });

  it("clamps refresh to at least 30 seconds and defaults to 45 seconds", () => {
    expect(DEFAULT_REFRESH_INTERVAL_MS).toBe(45_000);
    expect(MIN_REFRESH_INTERVAL_MS).toBe(30_000);
    expect(resolveRefreshIntervalMs(undefined)).toBe(45_000);
    expect(resolveRefreshIntervalMs("")).toBe(45_000);
    expect(resolveRefreshIntervalMs("not-a-number")).toBe(45_000);
    expect(resolveRefreshIntervalMs("5000")).toBe(30_000);
    expect(resolveRefreshIntervalMs("30000")).toBe(30_000);
    expect(resolveRefreshIntervalMs("60000")).toBe(60_000);
    expect(resolveRefreshIntervalMs(90_000)).toBe(90_000);
    expect(resolveRefreshIntervalMs(-100)).toBe(45_000);
  });
});
