import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { expect, test } from "../silent";

type Option = { label: string; correct: boolean; goto: string };
type Scene = { goto?: string; choice?: { options: Option[] }; ending?: { kind: string; title: string } };
type Story = { start?: string; scenes: Record<string, Scene> };
const OUT = "test-results/record";

for (const demo of [
  { name: "demo-a", url: "/?v4demo", file: "src/content/v4/sea-chest.story.json" },
  { name: "demo-b", url: "/?story=/demos/gift-of-the-magi.story.json", file: "public/demos/gift-of-the-magi.story.json" },
]) {
  test(`record ${demo.name}`, async ({ page }) => {
    const story = JSON.parse(readFileSync(demo.file, "utf8")) as Story;
    const t0 = Date.now();
    await page.goto(demo.url);
    const begin = page.getByRole("button", { name: "Begin" });
    if (await begin.waitFor({ timeout: 8000 }).then(() => true, () => false)) await begin.click();
    await page.waitForFunction(() => !!(window as unknown as { __engine?: { stage?: unknown } }).__engine?.stage, null, { timeout: 60_000 });
    // A log line every ~100 ms: time since the page opened (matches the video), scene, and each actor.
    await page.evaluate((start) => {
      const w = window as unknown as { __log: unknown[]; __engine: { runtime?: { currentScene: string | null }; stage: { actors: Map<string, Record<string, unknown> & { position: { x: number; y: number; z: number }; root: { visible: boolean; parent: unknown; rotation: { y: number } } }> } } };
      w.__log = [];
      const offset = Date.now() - start;
      const t = performance.now();
      setInterval(() => {
        const e = w.__engine;
        w.__log.push({
          t: +((performance.now() - t + offset) / 1000).toFixed(2),
          scene: e.runtime?.currentScene,
          actors: [...e.stage.actors].filter(([, a]) => a.root.visible && a.root.parent).map(([id, a]) => ({
            id, x: +a.position.x.toFixed(2), y: +a.position.y.toFixed(2), z: +a.position.z.toFixed(2), yaw: +a.root.rotation.y.toFixed(2),
            seated: a.seated ?? null, moving: a.move ? true : false, speed: typeof a.speed === "number" ? +(a.speed as number).toFixed(2) : null,
          })),
        });
      }, 100);
    }, t0);
    // One wrong choice at the first decision (to see an ending and Try again), then the right path.
    let scene = story.start ?? Object.keys(story.scenes)[0];
    let first = true;
    for (let guard = 0; guard < 12; guard++) {
      while (story.scenes[scene] && !story.scenes[scene].choice && !story.scenes[scene].ending) scene = story.scenes[scene].goto!;
      const c = story.scenes[scene]?.choice;
      if (!c) break;
      if (first) {
        first = false;
        const wrong = c.options.find((o) => !o.correct);
        if (wrong) {
          const b = page.getByRole("button", { name: wrong.label });
          await expect(b).toBeVisible({ timeout: 600_000 });
          await b.click();
          await page.getByRole("button", { name: "Try again" }).click({ timeout: 600_000 });
        }
      }
      const right = c.options.find((o) => o.correct)!;
      const b = page.getByRole("button", { name: right.label });
      await expect(b).toBeVisible({ timeout: 600_000 });
      await b.click();
      scene = right.goto;
    }
    while (story.scenes[scene] && !story.scenes[scene].ending) scene = story.scenes[scene].goto!;
    await expect(page.getByText(story.scenes[scene].ending!.title)).toBeVisible({ timeout: 600_000 });
    await page.waitForTimeout(2000);
    mkdirSync(OUT, { recursive: true });
    writeFileSync(`${OUT}/${demo.name}.log.json`, JSON.stringify(await page.evaluate(() => (window as unknown as { __log: unknown[] }).__log)));
    const video = page.video();
    await page.close();
    if (video) await video.saveAs(`${OUT}/${demo.name}.webm`);
  });
}
