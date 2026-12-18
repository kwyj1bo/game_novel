import { defineConfig } from "@playwright/test";
import base from "./playwright.v4.config";

// Records each V4 demo at normal speed (video plus a per-frame log of every
// actor) for reviewing animation faults frame by frame. Not part of the test
// runs: `npx playwright test -c playwright.record.config.ts`.
export default defineConfig({
  ...base,
  testDir: "tests/record",
  workers: 1,
  retries: 0,
  timeout: 30 * 60_000,
  outputDir: "test-results/record-raw",
  use: { ...base.use, headless: false, launchOptions: { args: [...(base.use?.launchOptions?.args ?? []), "--mute-audio"] }, video: { mode: "on", size: { width: 1280, height: 720 } } },
});
