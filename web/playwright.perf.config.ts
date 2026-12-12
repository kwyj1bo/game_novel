import { defineConfig } from "@playwright/test";
import base from "./playwright.v4.config";

// Performance measurements of the two V4 demos in the player (frame rate,
// frame time, draw calls, triangles, memory, load time and bytes). Not part of
// the normal test runs: `npx playwright test -c playwright.perf.config.ts`.
// Results go to test-results/perf/*.json. It measures the production build
// (vite build, served by vite preview), not the dev server.
const servers = Array.isArray(base.webServer) ? base.webServer : [];
export default defineConfig({
  ...base,
  webServer: [
    {
      command: "npx vite build --outDir test-results/perf-dist --emptyOutDir && npx vite preview --outDir test-results/perf-dist --port 5181 --strictPort",
      url: "http://localhost:5181",
      env: { API_TARGET: "http://localhost:8021" },
      timeout: 180_000,
      reuseExistingServer: false,
    },
    ...servers.slice(1),
  ],
  testDir: "tests/perf",
  workers: 1,
  retries: 0,
  timeout: 5 * 60_000,
  use: { ...base.use, headless: false },
});
