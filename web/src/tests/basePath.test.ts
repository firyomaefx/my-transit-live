import { describe, expect, it } from "vitest";
import { joinBasePath } from "../lib/settings";
import { normalizeBasePath } from "../../vite.config";

describe("joinBasePath: runtime public URLs are deploy-base aware", () => {
  it("resolves data/index.json beneath the configured base", () => {
    expect(joinBasePath("data/index.json", "/")).toBe("/data/index.json");
    expect(joinBasePath("data/index.json", "./")).toBe("./data/index.json");
    expect(joinBasePath("data/index.json", "/my-transit-live/")).toBe("/my-transit-live/data/index.json");
    expect(joinBasePath("data/index.json", "/my-transit-live")).toBe("/my-transit-live/data/index.json");
    expect(joinBasePath("/data/index.json", "/my-transit-live/")).toBe("/my-transit-live/data/index.json");
    expect(joinBasePath("data/daily-2026-01-01.json", "/preview/site/")).toBe(
      "/preview/site/data/daily-2026-01-01.json",
    );
  });

  it("supports absolute base URLs", () => {
    expect(joinBasePath("data/index.json", "https://example.test/my-transit-live/")).toBe(
      "https://example.test/my-transit-live/data/index.json",
    );
  });
});

describe("normalizeBasePath: VITE_BASE_PATH handling", () => {
  it("defaults to portable relative base and honors explicit overrides", () => {
    expect(normalizeBasePath(undefined)).toBe("./");
    expect(normalizeBasePath("")).toBe("./");
    expect(normalizeBasePath("   ")).toBe("./");
    expect(normalizeBasePath("/")).toBe("/");
    expect(normalizeBasePath("/my-transit-live")).toBe("/my-transit-live/");
    expect(normalizeBasePath("/my-transit-live/")).toBe("/my-transit-live/");
    expect(normalizeBasePath("my-transit-live")).toBe("/my-transit-live/");
    expect(normalizeBasePath("./")).toBe("./");
  });
});
