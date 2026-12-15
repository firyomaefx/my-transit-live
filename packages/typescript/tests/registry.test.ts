import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import {
  ConfigurationError,
  FeedNotFoundError,
  defaultRegistryPath,
  endpointIdFromUrl,
  loadRegistry,
  parseRegistry,
  type RegistryDict,
} from "../src/index.js";
import { BUNDLED_CONFIG, CANONICAL_CONFIG } from "./helpers.js";

const tempDir = mkdtempSync(path.join(tmpdir(), "my-transit-live-ts-"));
afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function configClone(registry: ReturnType<typeof loadRegistry>): RegistryDict {
  return JSON.parse(JSON.stringify(registry.to_dict())) as RegistryDict;
}

describe("registry", () => {
  it("loads the 14 canonical services and derives endpoint counts", () => {
    const registry = loadRegistry(CANONICAL_CONFIG);
    expect(registry.services).toHaveLength(14);
    expect(registry.realtime_services()).toHaveLength(13);
    expect(registry.realtime_endpoints()).toHaveLength(14);
    expect(registry.static_endpoints()).toHaveLength(15);
    expect(registry.schema_version).toBe("1.0.0");
    expect(registry.timezone).toBe("Asia/Kuala_Lumpur");
    expect(registry.api.stale_after_seconds).toBe(120);
    expect(registry.api.future_skew_seconds).toBe(60);

    const rail = registry.get("rapid-rail-kl");
    expect(rail.static_only).toBe(true);
    expect(rail.has_realtime).toBe(false);
    expect(rail.hasRealtime).toBe(false);
    expect(rail.mode).toBe("RAIL");
    expect(rail.realtime_urls).toHaveLength(0);
    expect(rail.static_urls).toHaveLength(1);

    const seremban = registry.get("mybas-seremban");
    expect(seremban.realtime_urls).toHaveLength(2);
    expect(seremban.static_urls).toHaveLength(2);
    expect(seremban.bbox).toEqual([101.3, 2.3, 102.7, 3.2]);
    expect(seremban.has_realtime).toBe(true);

    expect(registry.static_services()).toHaveLength(14);
    expect(registry.realtimeServices()).toHaveLength(13);
    expect(registry.staticServices()).toHaveLength(14);
    expect(registry.realtimeEndpoints()).toHaveLength(14);
    expect(registry.staticEndpoints()).toHaveLength(15);
    expect(registry.toDict()).toEqual(registry.to_dict());
    expect(() => registry.get("missing")).toThrow(FeedNotFoundError);
    expect(() => registry.get("missing")).toThrow("Unknown feed 'missing'");
  });

  it("resolves the default registry and bundles identical canonical bytes", () => {
    const bundled = loadRegistry(BUNDLED_CONFIG);
    const canonical = loadRegistry(CANONICAL_CONFIG);
    expect(bundled.services).toHaveLength(14);
    expect(bundled.to_dict()).toEqual(canonical.to_dict());
    expect(defaultRegistryPath()).not.toBeNull();
    expect(loadRegistry().services).toHaveLength(14);
    const digest = (file: string): string =>
      createHash("sha256").update(readFileSync(file)).digest("hex");
    expect(digest(BUNDLED_CONFIG)).toBe(digest(CANONICAL_CONFIG));
  });

  it("round-trips to_dict through parseRegistry", () => {
    const registry = loadRegistry(CANONICAL_CONFIG);
    const data = registry.to_dict();
    expect(data.services).toHaveLength(14);
    expect(registry.realtime_services()).toHaveLength(13);
    const parsed = parseRegistry(data);
    expect(parsed.services).toHaveLength(14);
    expect(parsed.services[0]?.id).toBe("ktmb");
    expect(parsed.to_dict()).toEqual(data);
    expect(parseRegistry(data).to_dict()).toEqual(registry.to_dict());
  });

  it("derives stable endpoint ids from query categories and paths", () => {
    expect(endpointIdFromUrl("https://api.data.gov.my/gtfs-realtime/vehicle-position/prasarana?category=rapid-bus-kl")).toBe("rapid-bus-kl");
    expect(endpointIdFromUrl("https://example.test/feed?category=mybas-seremban-a&x=1")).toBe("mybas-seremban-a");
    expect(endpointIdFromUrl("https://example.test/feed?category=&x=1")).toBe("feed");
    expect(endpointIdFromUrl("https://api.data.gov.my/gtfs-realtime/vehicle-position/ktmb")).toBe("ktmb");
    expect(endpointIdFromUrl("https://api.data.gov.my/gtfs-static/mybas-seremban-a/")).toBe("mybas-seremban-a");
    expect(() => endpointIdFromUrl("https://example.test/")).toThrow(ConfigurationError);
    expect(() => endpointIdFromUrl("https://example.test/?category=")).toThrow(ConfigurationError);
    // urlparse("not a url") has one path part, so the relative fallback also returns it.
    expect(endpointIdFromUrl("not a url")).toBe("not a url");
  });

  it("rejects missing, malformed and invalid configuration with ConfigurationError", () => {
    expect(() => loadRegistry(path.join(tempDir, "absent.json"))).toThrow(ConfigurationError);
    const malformed = path.join(tempDir, "bad.json");
    writeFileSync(malformed, "{not json", "utf8");
    expect(() => loadRegistry(malformed)).toThrow(ConfigurationError);
    expect(() => parseRegistry({ api: {}, services: [] })).toThrow(ConfigurationError);
    expect(() => parseRegistry(null)).toThrow(ConfigurationError);
    expect(() => parseRegistry({ api: {}, services: "nope" })).toThrow(ConfigurationError);

    const registry = loadRegistry(CANONICAL_CONFIG);

    const invertedLongitude = configClone(registry);
    invertedLongitude.services[1]!.bbox = [101.0, 3.0, 100.0, 4.0];
    expect(() => parseRegistry(invertedLongitude)).toThrow(ConfigurationError);

    const invalidLatitude = configClone(registry);
    invalidLatitude.services[1]!.bbox = [101.2, 2.7, 102.0, 91.0];
    expect(() => parseRegistry(invalidLatitude)).toThrow(ConfigurationError);

    const wrongArity = configClone(registry);
    wrongArity.services[1]!.bbox = [101.2, 2.7, 102.0] as never;
    expect(() => parseRegistry(wrongArity)).toThrow(ConfigurationError);

    const duplicateIds = configClone(registry);
    duplicateIds.services[1]!.id = duplicateIds.services[0]!.id;
    expect(() => parseRegistry(duplicateIds)).toThrow(ConfigurationError);

    const noServices = configClone(registry);
    noServices.services = [];
    expect(() => parseRegistry(noServices)).toThrow(ConfigurationError);

    const missingStatic = configClone(registry);
    missingStatic.services[1]!.static_urls = [];
    expect(() => parseRegistry(missingStatic)).toThrow(ConfigurationError);

    const missingRealtime = configClone(registry);
    missingRealtime.services[1]!.realtime_urls = [];
    missingRealtime.services[1]!.static_only = false;
    expect(() => parseRegistry(missingRealtime)).toThrow(ConfigurationError);

    const missingName = configClone(registry);
    missingName.services[1]!.name = "";
    expect(() => parseRegistry(missingName)).toThrow(ConfigurationError);
  });

  it("fills model defaults for a minimal valid service", () => {
    const base = loadRegistry(CANONICAL_CONFIG);
    const parsed = parseRegistry({
      api: base.api,
      services: [
        {
          id: "static-only",
          name: "Static Only",
          static_url: "https://example.test/static/static-only",
          realtime_urls: [],
          static_only: true,
        },
      ],
    });
    const service = parsed.get("static-only");
    expect(service.city).toBe("");
    expect(service.region).toBe("");
    expect(service.mode).toBe("UNKNOWN");
    expect(service.bbox).toBeNull();
    expect(service.bbox_provenance).toBe("");
    expect(service.trip_id_strategy).toBe("exact_then_prefix");
    expect(service.attribution).toBe("");
    expect(service.static_urls).toEqual(["https://example.test/static/static-only"]);
    expect(service.realtime_urls).toEqual([]);
    expect(service.has_realtime).toBe(false);
    expect(parsed.schema_version).toBe("");
    expect(parsed.timezone).toBe("Asia/Kuala_Lumpur");
    expect(parsed.realtime_services()).toEqual([]);
    expect(parsed.static_endpoints()).toEqual([
      ["static-only", "https://example.test/static/static-only"],
    ]);
  });
});
