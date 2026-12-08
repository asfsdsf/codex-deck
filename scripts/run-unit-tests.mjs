import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

function collectTestFiles(directory) {
  const entries = readdirSync(directory, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const entryPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTestFiles(entryPath));
      continue;
    }
    if (entry.isFile() && entry.name.endsWith(".test.ts")) {
      files.push(entryPath);
    }
  }

  return files;
}

const testsDirectory = resolve("tests/unit");
const testFiles = collectTestFiles(testsDirectory).sort();

if (testFiles.length === 0) {
  console.error(`No unit test files found under ${testsDirectory}`);
  process.exit(1);
}

// Servers started by tests must not touch the user's browser-control state
// (~/.codex-deck/browser): the side panel reads where Codex Deck is from there.
const browserStateDir =
  process.env.CODEX_DECK_BROWSER_STATE_DIR ??
  mkdtempSync(join(tmpdir(), "codex-deck-unit-browser-"));

// A shell that Codex Deck's daemon started (its terminal, a Codex session)
// carries the daemon's settings; tests that see them write into the live
// daemon's state folder. Run tests as if no daemon managed them.
const testEnv = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => !name.startsWith("CODEX_DECK_DAEMON_"),
  ),
);

const runnerCommand = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const result = spawnSync(
  runnerCommand,
  [
    "exec",
    "tsx",
    "--tsconfig",
    "tsconfig.test.json",
    "--test",
    "--test-concurrency=4",
    ...testFiles,
  ],
  {
    stdio: "inherit",
    env: { ...testEnv, CODEX_DECK_BROWSER_STATE_DIR: browserStateDir },
    shell: process.platform === "win32",
  },
);

if (!process.env.CODEX_DECK_BROWSER_STATE_DIR)
  rmSync(browserStateDir, { recursive: true, force: true });

if (result.error) {
  throw result.error;
}

process.exit(result.status ?? 1);
