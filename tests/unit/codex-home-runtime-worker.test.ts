import assert from "node:assert/strict";
import test from "node:test";
import { fork, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const workerModuleUrl = pathToFileURL(
  resolve("api/codex-home-runtime-worker.ts"),
).href;

/**
 * A runtime child that serves requests through the real worker and, like a
 * runtime with file watchers and subprocesses, never exits on its own.
 */
function runtimeSource(markerPath: string, startAfterDisconnect: boolean) {
  const start = [
    `const { startCodexHomeRuntimeWorker } = await import(${JSON.stringify(workerModuleUrl)});`,
    "await startCodexHomeRuntimeWorker(",
    '  { fetch: () => new Response("ok") },',
    "  {",
    "    onDisconnect: async () => {",
    "      await new Promise((resolve) => setTimeout(resolve, 20));",
    `      writeFileSync(${JSON.stringify(markerPath)}, "stopped");`,
    "      process.exit(0);",
    "    },",
    "  },",
    ");",
  ].join("\n");
  return [
    'import { writeFileSync } from "node:fs";',
    "setInterval(() => {}, 1000);",
    startAfterDisconnect
      ? [
          'process.once("disconnect", async () => {',
          start,
          "});",
          'process.send?.({ type: "fixture-booted" });',
        ].join("\n")
      : start,
  ].join("\n");
}

function waitForMessage(child: ChildProcess, type: string): Promise<void> {
  return new Promise((resolveMessage, reject) => {
    const onMessage = (message: unknown) => {
      if ((message as { type?: unknown } | null)?.type === type) {
        child.off("message", onMessage);
        child.off("exit", onExit);
        resolveMessage();
      }
    };
    const onExit = (code: number | null) => {
      reject(new Error(`runtime exited (${code}) before sending ${type}`));
    };
    child.on("message", onMessage);
    child.once("exit", onExit);
  });
}

function waitForExit(child: ChildProcess): Promise<number | null> {
  return new Promise((resolveExit, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error("runtime kept running after its parent disconnected"));
    }, 10_000);
    child.once("exit", (code) => {
      clearTimeout(timeout);
      resolveExit(code);
    });
  });
}

async function runDisconnectScenario(startAfterDisconnect: boolean) {
  const root = await mkdtemp(join(tmpdir(), "codex-deck-runtime-worker-"));
  const entryPath = join(root, "runtime.mts");
  const markerPath = join(root, "stopped.txt");
  await writeFile(entryPath, runtimeSource(markerPath, startAfterDisconnect));
  const child = fork(entryPath, [], {
    execArgv: process.execArgv,
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
  try {
    await waitForMessage(
      child,
      startAfterDisconnect ? "fixture-booted" : "codex-home-runtime-ready",
    );
    const exited = waitForExit(child);
    // Closing the channel is what the runtime sees when its daemon dies.
    child.disconnect();
    assert.equal(await exited, 0);
    assert.equal(await readFile(markerPath, "utf8"), "stopped");
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
    }
    await rm(root, { recursive: true, force: true });
  }
}

test("runtime worker shuts down when its parent daemon disconnects", async () => {
  await runDisconnectScenario(false);
});

test("runtime worker shuts down when the parent left before it was ready", async () => {
  await runDisconnectScenario(true);
});
