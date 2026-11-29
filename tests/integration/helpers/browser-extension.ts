import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

/** Shared setup for the Codex Deck Browser extension specs. */

declare global {
  /** The extension API, as the specs use it inside extension pages and the worker. */
  const chrome: {
    runtime: { sendMessage(message: unknown): Promise<unknown> };
    windows: {
      create(options: { url: string; type?: string }): Promise<unknown>;
    };
  };
}

export const repoRoot = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
);
export const extensionDir = join(repoRoot, "dist", "browser-extension");
/** Pinned by the manifest's `key`. */
export const EXTENSION_ID = "chmieadiakpljdbkbfhibpiojminjidg";
export const BRIDGE_STATUS_URL = "http://127.0.0.1:17860/status";

/** Playwright's Chromium, or the newest complete cached build when that one is broken. */
export function chromiumExecutable(): string | undefined {
  if (process.env.CODEX_DECK_TEST_CHROMIUM)
    return process.env.CODEX_DECK_TEST_CHROMIUM;
  const healthy = (executable: string) => {
    const app = executable.split("/Contents/MacOS/")[0] ?? "";
    if (!app.endsWith(".app")) return existsSync(executable);
    const frameworks = join(app, "Contents", "Frameworks");
    return (
      existsSync(frameworks) &&
      readdirSync(frameworks).some((name) => {
        const versions = join(frameworks, name, "Versions");
        return (
          name.endsWith("Framework.framework") &&
          existsSync(versions) &&
          readdirSync(versions).some((version) => /^\d/.test(version))
        );
      })
    );
  };
  if (healthy(chromium.executablePath())) return undefined;
  const cache = join(homedir(), "Library", "Caches", "ms-playwright");
  if (!existsSync(cache)) return undefined;
  for (const entry of readdirSync(cache)
    .filter((name) => /^chromium-\d+$/.test(name))
    .sort()
    .reverse()) {
    const executable = join(
      cache,
      entry,
      "chrome-mac-arm64",
      "Google Chrome for Testing.app",
      "Contents",
      "MacOS",
      "Google Chrome for Testing",
    );
    if (existsSync(executable) && healthy(executable)) return executable;
  }
  return undefined;
}

/** The bridge's /status, or null while it is not up. */
export async function bridgeStatus(): Promise<Record<string, any> | null> {
  return fetch(BRIDGE_STATUS_URL)
    .then((response) => response.json())
    .catch(() => null);
}

/**
 * The extension always connects to 127.0.0.1:17860. When a real Codex Deck's
 * bridge already holds that port, the test bridge cannot start and the test
 * extension would drive the real Codex Deck (and the user's real Codex), so
 * refuse to run.
 */
export async function assertNoOtherBridge(): Promise<void> {
  const status = await bridgeStatus();
  if (status)
    throw new Error(
      `A browser bridge is already running on 127.0.0.1:17860 (pid ${status.pid}, ` +
        `Codex Deck ${status.deck?.url ?? "unknown"}). Stop it before running the ` +
        "browser specs: their extension would talk to that Codex Deck instead.",
    );
}

/** Waits until the bridge on the port is the one this test started. */
export async function waitForOwnBridge(pid: number | undefined): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const status = await bridgeStatus();
    if (status && status.pid === pid) return;
    if (status && status.pid !== pid)
      throw new Error(
        `Another browser bridge (pid ${status.pid}) answered on 127.0.0.1:17860.`,
      );
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("The test's browser bridge did not start.");
}
