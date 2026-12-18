import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "../silent";

// V4 end to end: the hand-made Demo A in the player (wrong choice, retry,
// right path to the end), and the product flow on the V4 service with the
// fake pipeline (account, credential, upload, index, generate, play).

type Option = { label: string; correct: boolean; goto: string };
type Scene = { choice?: { prompt: string; options: Option[] }; ending?: { kind: string; title: string } };
const demoA = JSON.parse(readFileSync("src/content/v4/sea-chest.story.json", "utf8")) as { scenes: Record<string, Scene> };

async function choose(page: Page, label: string) {
  const option = page.getByRole("button", { name: label });
  await expect(option).toBeVisible({ timeout: 120_000 });
  await option.click();
}

test("Demo A: a wrong choice ends the run, Try again returns to the decision, the right path reaches victory", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/?v4demo&scene=chest&mute&fast");
  const first = demoA.scenes.chest.choice!;
  const wrong = first.options.find((o) => !o.correct)!;
  await choose(page, wrong.label);
  await expect(page.getByText(demoA.scenes[wrong.goto].ending!.title)).toBeVisible({ timeout: 120_000 });
  await page.getByRole("button", { name: "Try again" }).click();
  // Back at the decision: take the right path through every later choice.
  let scene = "chest";
  for (let guard = 0; guard < 6; guard++) {
    const c = demoA.scenes[scene].choice;
    if (!c) break;
    const right = c.options.find((o) => o.correct)!;
    await choose(page, right.label);
    scene = right.goto;
    while (!demoA.scenes[scene].choice && !demoA.scenes[scene].ending) scene = (demoA.scenes[scene] as { goto: string } & Scene).goto;
  }
  const ending = demoA.scenes[scene].ending!;
  expect(ending.kind).toBe("victory");
  await expect(page.getByText(ending.title)).toBeVisible({ timeout: 120_000 });
  expect(errors).toEqual([]);
});

test("product: public demos are listed and play without an account", async ({ page }) => {
  await page.goto("/");
  const card = page.getByRole("link", { name: /Sea-Chest/ });
  await expect(card).toBeVisible();
  await card.click();
  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page.locator("canvas")).toBeVisible({ timeout: 60_000 });
});

test("product: register, add a credential, upload, index, generate and play a chapter (fake pipeline)", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Create an account" }).click();
  await page.getByLabel("Email").fill(`reader${Date.now()}@example.test`);
  await page.getByLabel("Password").fill("a long test password 123");
  await page.getByRole("button", { name: "Register" }).click();
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await expect(nav.getByRole("link", { name: "Settings" })).toBeVisible();

  await nav.getByRole("link", { name: "Settings" }).click();
  // The form is inert until the saved credentials have loaded.
  await expect(page.getByText("No saved credentials.")).toBeVisible();
  await page.getByLabel("Provider").selectOption("fake");
  await page.getByLabel("API key").fill("fake-test-key-0000");
  await page.getByRole("button", { name: "Save credential" }).click();
  await expect(page.getByText("Credential saved.")).toBeVisible();
  // The key is never kept in the browser.
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
  expect(stored).not.toContain("fake-test-key-0000");

  await nav.getByRole("link", { name: "Library" }).click();
  await page.getByLabel(/Book file/).setInputFiles({
    name: "letter.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(
      "Chapter One\n\nMartha came into the parlour early. Martha was tired, and the house was cold.\n\n" +
        "On the table lay a letter. Martha picked it up and turned it over. It was addressed to Joseph.\n\n" +
        "When Joseph came down, Martha held out the letter. Joseph read it slowly and sat down on the bench.\n\n" +
        "Joseph said nothing for a long time. Martha watched him from the window.\n\n" +
        "At last Joseph folded the letter and put it in his coat. Martha asked him what it said.\n\n" +
        "Joseph told her that his brother was coming home, and Martha smiled for the first time that winter.\n",
    ),
  });
  await page.getByRole("button", { name: "Upload and index" }).click();
  // The studio page follows the index job through its stages.
  await expect(page.getByText(/ready/i).first()).toBeVisible({ timeout: 120_000 });
  await page.getByRole("link", { name: /Back to library|Open book/ }).first().click();
  await page.getByRole("link", { name: /Open book|letter/i }).first().click();
  await page.getByRole("button", { name: /Generate|Start generation/ }).first().click();
  const start = page.getByRole("button", { name: "Start generation" });
  if (await start.isVisible()) await start.click();
  const play = page.getByRole("link", { name: /Play/ }).first();
  await expect(play).toBeVisible({ timeout: 120_000 });
  await play.click();
  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page.locator("canvas")).toBeVisible({ timeout: 60_000 });
  // The offline story plays to its ending.
  await expect(page.getByText("The chapter ends.")).toBeVisible({ timeout: 60_000 });
});
