import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

// Codex Deck servers started by the specs must not touch the user's
// browser-control state (~/.codex-deck/browser), where the side panel reads
// which Codex Deck to talk to. Workers inherit this from the runner.
process.env.CODEX_DECK_BROWSER_STATE_DIR ??= mkdtempSync(
  join(tmpdir(), "codex-deck-e2e-browser-"),
);

export default defineConfig({
  testDir: "./tests/integration",
  // Every test starts its own Codex Deck on a scratch home and port, so
  // tests run side by side; files that share setup ask for serial mode.
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: "50%",
  timeout: 30_000,
  expect: {
    timeout: 10_000,
  },
  reporter: process.env.CI
    ? [["github"], ["html", { open: "never" }]]
    : [["list"], ["html", { open: "never" }]],
  use: {
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: {
          width: 1440,
          height: 960,
        },
      },
    },
  ],
});
