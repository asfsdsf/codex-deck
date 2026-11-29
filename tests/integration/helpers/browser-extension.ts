import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";

/** Shared setup for the Codex Deck Browser extension specs. */

declare global {
  /** The extension API, as the specs use it inside extension pages and the worker. */
  const chrome: {
    runtime: { sendMessage(message: unknown): Promise<unknown> };
    storage: { local: { set(items: Record<string, unknown>): Promise<void> } };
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
/** Pinned by the manifest's `key`. */
export const EXTENSION_ID = "chmieadiakpljdbkbfhibpiojminjidg";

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

export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return typeof address === "object" && address ? address.port : 0;
}

export interface TestExtension {
  /** The unpacked extension, built for `port`. */
  dir: string;
  /** The bridge port this copy talks to; never the user's 17860. */
  port: number;
  /** Environment for the bridge and MCP server of this copy. */
  env: Record<string, string>;
}

let built: Promise<TestExtension> | undefined;

/**
 * A copy of the extension built for a free port of its own (once per test
 * worker). A copy the user installed talks to 17860 only, so it never joins a
 * test bridge, and test runs, including parallel ones, never reach the
 * user's bridge or each other.
 */
export function testExtension(): Promise<TestExtension> {
  built ??= (async () => {
    const port = await freePort();
    const dir = mkdtempSync(join(tmpdir(), "codex-deck-test-extension-"));
    const { buildExtension } = (await import(
      pathToFileURL(join(repoRoot, "browser-extension", "build.mjs")).href
    )) as {
      buildExtension(options: {
        outDir: string;
        port: number;
      }): Promise<string>;
    };
    await buildExtension({ outDir: dir, port });
    return { dir, port, env: { CODEX_DECK_BROWSER_PORT: String(port) } };
  })();
  return built;
}

/** The bridge's /status on `port`, or null while it is not up. */
export async function bridgeStatus(
  port: number,
): Promise<Record<string, any> | null> {
  return fetch(`http://127.0.0.1:${port}/status`)
    .then((response) => response.json())
    .catch(() => null);
}

/** Waits until the bridge on `port` is the one this test started. */
export async function waitForOwnBridge(
  pid: number | undefined,
  port: number,
): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const status = await bridgeStatus(port);
    if (status && status.pid === pid) return;
    if (status && status.pid !== pid)
      throw new Error(
        `Another browser bridge (pid ${status.pid}) answered on 127.0.0.1:${port}.`,
      );
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("The test's browser bridge did not start.");
}
