import { defineConfig } from "@playwright/test";

// V4 end-to-end tests: the product UI against the V4 service with the fake
// pipeline (no model calls), and the V4 demos in the player. Own ports and a
// throwaway data directory: nothing touches a real library.
export default defineConfig({
  testDir: "tests/e2e-v4",
  timeout: 4 * 60_000,
  workers: 2,
  retries: 1,
  reporter: [["list"]],
  use: {
    baseURL: "http://localhost:5181",
    viewport: { width: 1280, height: 720 },
    trace: "on-first-retry",
    launchOptions: { args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist", "--mute-audio"] },
  },
  webServer: [
    {
      command: "npx vite --port 5181 --strictPort",
      url: "http://localhost:5181",
      env: { API_TARGET: "http://localhost:8021" },
      reuseExistingServer: false,
    },
    {
      command: "rm -rf web/test-results/v4 && mkdir -p web/test-results/v4 && venv/bin/uvicorn app.main:app --port 8021",
      cwd: "..",
      url: "http://localhost:8021/docs",
      env: {
        V4_PIPELINE: "fake",
        V4_MODE: "local",
        DATABASE_URL: "sqlite:///web/test-results/v4/v4.db",
        STORAGE_URL: "web/test-results/v4/storage",
        V4_WORK_DIR: "web/test-results/v4/work",
        NOVEL_LIBRARY: "web/test-results/v4/library",
        NOVEL_ASSET_AI: "0",
        NOVEL_EMBEDDINGS: "0",
      },
      reuseExistingServer: false,
    },
  ],
});
