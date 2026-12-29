import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { createTempCodexDir } from "../unit/test-utils";
import { freePort } from "./helpers/browser-extension";

test.skip(process.platform !== "win32", "Windows tray launcher protocol");

for (const occupied of [false, true]) {
  test(
    occupied
      ? "tray startup rejects an occupied port without signalling readiness"
      : "tray waits for the local server and shuts it down on pipe closure",
    async () => {
      const { rootDir, cleanup } = await createTempCodexDir("deck tray ");
      const port = await freePort();
      const other = createServer();
      if (occupied) {
        other.listen(port, "127.0.0.1");
        await once(other, "listening");
      }
      const child = spawn(
        process.execPath,
        ["dist/index.js", "--port", String(port), "--local-only", "--no-open"],
        {
          env: {
            ...process.env,
            CODEX_HOME: rootDir,
            CODEX_DECK_WINDOWS_TRAY: "1",
            CODEX_DECK_WINDOWS_UPDATE_DIR: join(rootDir, "updates"),
            CODEX_DECK_DAEMON_START_DIRECTORY: process.cwd(),
            CODEX_DECK_BROWSER_STATE_DIR: join(rootDir, "browser"),
          },
          windowsHide: true,
        },
      );
      const closed = once(child, "close");
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => (stdout += chunk));
      child.stderr.on("data", (chunk) => (stderr += chunk));
      try {
        const ready = "CODEX_DECK_READY " + port;
        if (occupied) {
          await expect.poll(() => child.exitCode, { timeout: 15000 }).toBe(1);
          await closed;
          expect(stderr).toContain("EADDRINUSE");
          expect(stdout).not.toContain(ready);
          expect(other.listening).toBe(true);
        } else {
          await expect.poll(() => stdout, { timeout: 15000 }).toContain(ready);
          const url = "http://127.0.0.1:" + port + "/";
          expect((await fetch(url, { method: "HEAD" })).ok).toBe(true);
          const status = await (
            await fetch(url + "api/codex-deck/update")
          ).json();
          expect(status.restartSupported).toBe(true);
          expect(status.defaultSourceRoot).toBe(process.cwd());
          expect(status.windowsTray.releaseId).toBeNull();
          child.stdin.end();
          await expect.poll(() => child.exitCode, { timeout: 12000 }).toBe(0);
          await expect(fetch(url)).rejects.toThrow();
        }
      } finally {
        if (child.exitCode === null) child.kill();
        await closed;
        if (other.listening) other.close();
        await cleanup();
      }
    },
  );
}
