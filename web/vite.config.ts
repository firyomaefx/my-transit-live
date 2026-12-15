import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

/**
 * Normalize VITE_BASE_PATH for Vite's `base` option.
 *  - unset/blank -> "./" so the built site is portable from any folder or file host
 *  - "/"          -> "/" (explicit domain root)
 *  - "/my-transit-live" -> "/my-transit-live/" (GitHub Pages project path)
 *  - "my-transit-live"  -> "/my-transit-live/"
 *  - full https URL -> kept, with a trailing slash
 */
export function normalizeBasePath(raw: string | undefined): string {
  const value = (raw ?? "").trim();
  if (!value) return "./";
  if (value === "/") return "/";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return value.endsWith("/") ? value : `${value}/`;
  if (value.startsWith("./") || value.startsWith("../")) return value.endsWith("/") ? value : `${value}/`;
  const withLeadingSlash = value.startsWith("/") ? value : `/${value}`;
  return withLeadingSlash.endsWith("/") ? withLeadingSlash : `${withLeadingSlash}/`;
}

export default defineConfig(({ mode }) => {
  // loadEnv reads .env files as well as process.env; process.env is checked first
  // so CI/deploy systems can inject VITE_BASE_PATH directly.
  const fileEnv = loadEnv(mode, process.cwd(), "");
  const base = normalizeBasePath(process.env.VITE_BASE_PATH ?? fileEnv.VITE_BASE_PATH);

  return {
    base,
    // `vite build` still produces the ordinary `dist/` used by tests and any
    // static host. `cf build` sets its Build Output flag, so the official
    // Cloudflare plugin emits an assets-only Worker bundle for deployment.
    plugins: [react(), cloudflare()],
    build: {
      target: "es2022",
      sourcemap: false,
      chunkSizeWarningLimit: 1200,
    },
    test: {
      environment: "node",
      include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
      restoreMocks: true,
    },
  };
});
