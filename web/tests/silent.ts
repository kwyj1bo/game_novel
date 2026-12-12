import { test as base } from "@playwright/test";

// Test browsers play silently. Music goes through Web Audio, which the
// configs mute with --mute-audio; spoken lines go through the system speech
// service, which that flag does not reach. Without a speech engine the player
// stays silent and advances each line on reading time.
export const test = base.extend({
  page: async ({ page }, use) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, "speechSynthesis", { value: undefined, configurable: true });
    });
    await use(page);
  },
});
export { expect } from "@playwright/test";
