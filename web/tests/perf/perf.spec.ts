import { mkdirSync, writeFileSync } from "node:fs";
import { test } from "@playwright/test";

// Measures each demo while it plays at normal speed: one run, one machine.
// The numbers depend on the GPU, the window size and the browser, so the
// output records those too.
const SECONDS = 30;
const OUT = "test-results/perf";

for (const demo of [
  { name: "demo-a", url: "/?v4demo&mute" },
  { name: "demo-b", url: "/?story=/demos/gift-of-the-magi.story.json&mute" },
]) {
  test(`perf: ${demo.name}`, async ({ page, browserName }) => {
    const t0 = Date.now();
    await page.goto(demo.url);
    // Some players open on a Begin button, others start by themselves.
    const begin = page.getByRole("button", { name: "Begin" });
    const actorOn = () =>
      page.evaluate(() => {
        const e = (window as unknown as { __engine?: { stage?: { actors: Map<string, { root: { visible: boolean } }> } } }).__engine;
        return !!e?.stage && [...e.stage.actors.values()].some((a) => a.root.visible);
      });
    let hasBegin = false;
    for (let i = 0; i < 600 && !hasBegin; i++) {
      if (await begin.isVisible().catch(() => false)) hasBegin = true;
      else if (await actorOn()) break;
      else await page.waitForTimeout(50);
    }
    const toBegin = Date.now() - t0;
    if (hasBegin) await begin.click();
    // First frame with a character on stage.
    await page.waitForFunction(
      () => {
        const e = (window as unknown as { __engine?: { stage?: { actors: Map<string, { root: { visible: boolean } }> } } }).__engine;
        return !!e?.stage && [...e.stage.actors.values()].some((a) => a.root.visible);
      },
      null,
      { timeout: 120_000 },
    );
    const toFirstActor = Date.now() - t0;

    const sample = await page.evaluate(async (seconds) => {
      type Info = { autoReset: boolean; reset(): void; render: { calls: number; triangles: number }; memory: { geometries: number; textures: number }; programs?: unknown[] };
      const e = (window as unknown as { __engine: { renderer: { gl: { info: Info; getPixelRatio(): number; domElement: HTMLCanvasElement } } } }).__engine;
      const gl = e.renderer.gl;
      // Count every render pass of a frame (scene and post-processing), not
      // only the last one: reset the counters once per frame ourselves.
      gl.info.autoReset = false;
      gl.info.reset();
      const times: number[] = [];
      const calls: number[] = [];
      const tris: number[] = [];
      let last = performance.now();
      const end = last + seconds * 1000;
      await new Promise<void>((done) => {
        const tick = (now: number) => {
          times.push(now - last);
          last = now;
          calls.push(gl.info.render.calls);
          tris.push(gl.info.render.triangles);
          gl.info.reset();
          if (now < end) requestAnimationFrame(tick);
          else done();
        };
        requestAnimationFrame(tick);
      });
      times.shift();
      calls.shift();
      tris.shift();
      gl.info.autoReset = true;
      const sorted = [...times].sort((a, b) => a - b);
      const pct = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
      const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / Math.max(1, a.length);
      const mem = (performance as unknown as { memory?: { usedJSHeapSize: number; totalJSHeapSize: number } }).memory;
      const res = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
      const dbg = (() => {
        const c = document.createElement("canvas").getContext("webgl2");
        const ext = c?.getExtension("WEBGL_debug_renderer_info");
        return ext && c ? String(c.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : "unknown";
      })();
      return {
        frames: times.length,
        fps_mean: +(1000 / mean(times)).toFixed(1),
        frame_ms_p50: +pct(0.5).toFixed(2),
        frame_ms_p95: +pct(0.95).toFixed(2),
        frame_ms_p99: +pct(0.99).toFixed(2),
        frames_over_33ms: times.filter((t) => t > 33.4).length,
        draw_calls_mean: Math.round(mean(calls)),
        draw_calls_max: Math.max(...calls),
        triangles_mean: Math.round(mean(tris)),
        triangles_max: Math.max(...tris),
        gpu_geometries: gl.info.memory.geometries,
        gpu_textures: gl.info.memory.textures,
        shader_programs: gl.info.programs?.length ?? null,
        js_heap_used_mb: mem ? +(mem.usedJSHeapSize / 1048576).toFixed(1) : null,
        resources: res.length,
        transfer_mb: +(res.reduce((s, r) => s + (r.transferSize || 0), 0) / 1048576).toFixed(2),
        decoded_mb: +(res.reduce((s, r) => s + (r.decodedBodySize || 0), 0) / 1048576).toFixed(2),
        canvas: `${gl.domElement.width}x${gl.domElement.height}`,
        pixel_ratio: gl.getPixelRatio(),
        gpu: dbg,
      };
    }, SECONDS);

    mkdirSync(OUT, { recursive: true });
    const result = {
      demo: demo.name,
      browser: browserName,
      measured_seconds: SECONDS,
      load_ms_to_begin_button: hasBegin ? toBegin : null,
      load_ms_to_first_character: toFirstActor,
      ...sample,
      note: "Production build served by vite preview, one run, local machine, headed Chromium.",
    };
    writeFileSync(`${OUT}/${demo.name}.json`, JSON.stringify(result, null, 1));
    console.log(JSON.stringify(result));
  });
}
