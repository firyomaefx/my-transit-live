import { defineConfig } from "cf/config";

/**
 * Public static delivery for the built dashboard.
 *
 * `cloudflare.config.ts` is the typed configuration used by the `cf` CLI.
 * There is intentionally no Worker entrypoint: Workers Static Assets serves
 * `dist/` directly. Client-side live feeds and scorecard fetches make this a
 * static site, with no API secrets or server-side rendering.
 */
export default defineConfig({
  worker: {
    name: "my-transit-live",
    compatibilityDate: "2026-12-15",
    workersDev: true,
    // Custom hostname on the active Cloudflare zone already managed by this
    // account. cf attaches the DNS record + certificate during deployment.
    domains: ["transit.duitpoket.fun"],
    assets: {
      htmlHandling: "auto-trailing-slash",
      notFoundHandling: "none",
    },
  },
});
