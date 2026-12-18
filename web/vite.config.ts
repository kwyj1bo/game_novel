import { defineConfig } from "vitest/config";

export default defineConfig({
  // /api goes to the Python backend (uvicorn app.main:app --port 8000).
  // API_TARGET lets the e2e suite point at its own backend and library.
  // changeOrigin stays off: the V4 API accepts a write only when its Origin
  // matches the Host the browser used (a CSRF check).
  server: { port: 5173, strictPort: true, proxy: { "/api": { target: process.env.API_TARGET ?? "http://localhost:8000", changeOrigin: false } } },
  test: {
    include: ["tests/unit/**/*.test.ts"],
    environment: "node",
  },
});
