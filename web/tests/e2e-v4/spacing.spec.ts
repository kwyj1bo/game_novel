import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "../silent";

// Spacing audit: plays every branch of both V4 demos (each wrong option, Try
// again, then the right one) and checks every frame that
//   - characters standing still keep a conversation distance apart,
//   - no character walks through another,
//   - no standing character overlaps a piece of furniture.
// Results and close-ups of held objects go to test-results/spacing/.

type Option = { label: string; correct: boolean; goto: string };
type Scene = { goto?: string; choice?: { options: Option[] }; ending?: { kind: string; title: string } };
type Story = { scenes: Record<string, Scene> };

// Centre to centre, in metres. People talking stand at least this far apart.
const TALK = 0.95;
// Closer than this, two bodies touch.
const TOUCH = 0.5;
// A body's radius, for overlaps with furniture.
const BODY = 0.2;

const OUT = "test-results/spacing";

interface Audit {
  frames: number;
  tooClose: { scene: string; a: string; b: string; d: number }[];
  touching: { scene: string; a: string; b: string; d: number; at: number[]; state: string[] }[];
  inFurniture: { scene: string; actor: string; x: number; z: number; moving: boolean }[];
  closest: number;
  holding: string[];
  beats: string[];
  sampleError?: string;
}

async function install(page: Page) {
  await page.waitForFunction(() => !!(window as unknown as { __engine?: { stage?: unknown } }).__engine?.stage, null, { timeout: 60_000 });
  await page.evaluate(
    ({ TALK, TOUCH, BODY }) => {
      type V = { x: number; z: number };
      type A = { position: V & { y: number }; root: { visible: boolean; parent: unknown }; seated?: boolean; move: unknown };
      type O = { node: { visible: boolean; parent: { name?: string } | null }; owner: string | null; hidden: boolean };
      type F = { minX: number; minZ: number; maxX: number; maxZ: number; yaw?: number };
      const w = window as unknown as {
        __engine: { stage: { update(dt: number): void; actors: Map<string, A>; objects: Map<string, O>; location?: { walk?: { obstacles: F[] } } }; runtime?: { currentScene: string | null } };
        __audit: Audit;
      };
      const e = w.__engine;
      const audit: Audit = { frames: 0, tooClose: [], touching: [], inFurniture: [], closest: 99, holding: [], beats: [] };
      w.__audit = audit;
      // The last beats started and finished, to tell where a run stalls.
      const d = (e as unknown as { runtime: { director: { play(b: unknown, i: boolean): Promise<void> } } }).runtime.director;
      const play = d.play.bind(d);
      d.play = async (b: unknown, i: boolean) => {
        const k = JSON.stringify(b).slice(0, 90);
        audit.beats.push(`> ${k}`);
        await play(b, i);
        audit.beats.push(`< ${k}`);
        if (audit.beats.length > 40) audit.beats.splice(0, audit.beats.length - 40);
      };
      const inside = (x: number, z: number, o: F, r: number) => {
        const cx = (o.minX + o.maxX) / 2, cz = (o.minZ + o.maxZ) / 2;
        const c = Math.cos(o.yaw ?? 0), s = Math.sin(o.yaw ?? 0);
        const dx = x - cx, dz = z - cz;
        const lx = c * dx - s * dz, lz = s * dx + c * dz;
        return Math.abs(lx) < (o.maxX - o.minX) / 2 + r && Math.abs(lz) < (o.maxZ - o.minZ) / 2 + r;
      };
      const update = e.stage.update.bind(e.stage);
      e.stage.update = (dt: number) => {
        update(dt);
        try {
          sample();
        } catch (err) {
          audit.sampleError = String(err);
        }
      };
      const sample = () => {
        audit.frames++;
        const scene = e.runtime?.currentScene ?? "?";
        const on = [...e.stage.actors].filter(([, a]) => a.root.visible && a.root.parent);
        for (let i = 0; i < on.length; i++)
          for (let j = i + 1; j < on.length; j++) {
            const [ia, a] = on[i];
            const [ib, b] = on[j];
            const d = Math.hypot(a.position.x - b.position.x, a.position.z - b.position.z);
            if (d < TOUCH)
              audit.touching.push({ scene, a: ia, b: ib, d: +d.toFixed(2), at: [a.position.x, a.position.z, b.position.x, b.position.z].map((n) => +n.toFixed(2)), state: [a.move ? "moving" : a.seated ? "seated" : "still", b.move ? "moving" : b.seated ? "seated" : "still"] });
            if (!a.move && !b.move && !a.seated && !b.seated) {
              audit.closest = Math.min(audit.closest, d);
              if (d < TALK) audit.tooClose.push({ scene, a: ia, b: ib, d: +d.toFixed(2) });
            }
          }
        const loc = e.stage.location as unknown as { walk?: { obstacles: F[] }; marks?: Record<string, V> } | undefined;
        const obs = loc?.walk?.obstacles ?? [];
        // A seat's own footprint: sitting down and getting up cross it by design.
        const seats = Object.entries(loc?.marks ?? {}).filter(([k]) => k.startsWith("seat_")).map(([, v]) => v);
        const isSeat = (o: F) => seats.some((p) => inside(p.x, p.z, o, 0));
        for (const [id, a] of on) {
          if (a.seated) continue;
          for (const o of obs.filter((f) => !isSeat(f)))
            if (inside(a.position.x, a.position.z, o, a.move ? 0 : BODY)) {
              audit.inFurniture.push({ scene, actor: id, x: +a.position.x.toFixed(2), z: +a.position.z.toFixed(2), moving: !!a.move });
              break;
            }
        }
        const held = [...e.stage.objects].filter(([, o]) => o.owner && o.node.visible && !o.hidden).map(([id, o]) => `${o.owner}:${id}`);
        const key = held.sort().join(",");
        if (key && audit.holding[audit.holding.length - 1] !== key) audit.holding.push(key);
      };
    },
    { TALK, TOUCH, BODY },
  );
}

async function playAllBranches(page: Page, story: Story, start: string, name: string) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let shots = 0;
  let lastHolding = "";
  const snap = async () => {
    const h = await page.evaluate(() => (window as unknown as { __audit: Audit }).__audit.holding.at(-1) ?? "");
    if (h && h !== lastHolding && shots < 10) {
      lastHolding = h;
      await page.screenshot({ path: `${OUT}/${name}-holding-${shots++}.png` });
    }
  };
  const waitFor = async (label: string) => {
    const b = page.getByRole("button", { name: label });
    for (let t = 0; t < 900 && !(await b.isVisible()); t++) {
      await snap();
      await page.waitForTimeout(500);
    }
    if (!(await b.isVisible())) {
      const state = await page.evaluate(() => {
        const w = window as unknown as { __audit: Audit; __engine: { runtime?: { currentScene: string | null }; stage: { actors: Map<string, { position: { x: number; z: number }; move: unknown; seated?: boolean }> } } };
        return { beats: w.__audit.beats.slice(-10), sampleError: w.__audit.sampleError, scene: w.__engine.runtime?.currentScene, frames: w.__audit.frames,
          actors: [...w.__engine.stage.actors].map(([id, a]) => [id, +a.position.x.toFixed(2), +a.position.z.toFixed(2), a.move ? "moving" : "", a.seated ? "seated" : ""]) };
      });
      console.log("STALL", label, JSON.stringify(state), errors);
    }
    await expect(b).toBeVisible();
    return b;
  };
  let scene = start;
  for (let guard = 0; guard < 12; guard++) {
    while (story.scenes[scene] && !story.scenes[scene].choice && !story.scenes[scene].ending) scene = story.scenes[scene].goto!;
    const c = story.scenes[scene]?.choice;
    if (!c) break;
    for (const wrong of c.options.filter((o) => !o.correct)) {
      await (await waitFor(wrong.label)).click();
      let end = wrong.goto;
      while (!story.scenes[end].ending) end = story.scenes[end].goto!;
      await expect(page.getByText(story.scenes[end].ending!.title)).toBeVisible({ timeout: 120_000 });
      await page.getByRole("button", { name: "Try again" }).click();
    }
    const right = c.options.find((o) => o.correct)!;
    await (await waitFor(right.label)).click();
    scene = right.goto;
  }
  while (story.scenes[scene] && !story.scenes[scene].ending) scene = story.scenes[scene].goto!;
  await expect(page.getByText(story.scenes[scene].ending!.title)).toBeVisible({ timeout: 180_000 });
  const audit = await page.evaluate(() => (window as unknown as { __audit: Audit }).__audit);
  mkdirSync(OUT, { recursive: true });
  const summary = {
    frames: audit.frames,
    closest_standing_m: +audit.closest.toFixed(2),
    frames_too_close: audit.tooClose.length,
    frames_touching: audit.touching.length,
    frames_in_furniture: audit.inFurniture.length,
    too_close_pairs: [...new Set(audit.tooClose.map((v) => `${v.scene} ${v.a}-${v.b}`))],
    touching_pairs: audit.touching.map((v) => `${v.scene} ${v.a}-${v.b} ${v.d} m at (${v.at[0]}, ${v.at[1]}) ${v.state[0]} and (${v.at[2]}, ${v.at[3]}) ${v.state[1]}`),
    in_furniture: Object.entries(
      audit.inFurniture.reduce<Record<string, number>>((m, v) => {
        const k = `${v.scene} ${v.actor}${v.moving ? " (walking)" : ""}`;
        m[k] = (m[k] ?? 0) + 1;
        return m;
      }, {}),
    ).map(([k, n]) => `${k}: ${n} frames, e.g. @${audit.inFurniture.find((v) => `${v.scene} ${v.actor}${v.moving ? " (walking)" : ""}` === k)!.x}`),
    holding: audit.holding,
    errors,
  };
  writeFileSync(`${OUT}/${name}.json`, JSON.stringify(summary, null, 1));
  return summary;
}

for (const demo of [
  { name: "demo-a", url: "/?v4demo&mute&fast", file: "src/content/v4/sea-chest.story.json" },
  { name: "demo-b", url: "/?story=/demos/gift-of-the-magi.story.json&mute&fast", file: "public/demos/gift-of-the-magi.story.json" },
]) {
  test(`spacing: ${demo.name}, every branch`, async ({ page }) => {
    test.setTimeout(25 * 60_000);
    const story = JSON.parse(readFileSync(demo.file, "utf8")) as Story & { start?: string };
    await page.goto(demo.url);
    const begin = page.getByRole("button", { name: "Begin" });
    if (await begin.waitFor({ timeout: 8000 }).then(() => true, () => false)) await begin.click();
    await install(page);
    const start = story.start ?? Object.keys(story.scenes)[0];
    const s = await playAllBranches(page, story, start, demo.name);
    expect(s.errors).toEqual([]);
    expect(s.frames_touching, s.touching_pairs.join("\n")).toBe(0);
    expect(s.frames_too_close, s.too_close_pairs.join("\n")).toBe(0);
    expect(s.frames_in_furniture, s.in_furniture.join("\n")).toBe(0);
  });
}
