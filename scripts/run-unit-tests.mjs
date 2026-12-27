import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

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
// How long each file's tests took in earlier runs (scripts/unit-test-timings.mjs).
const timesFile = resolve(
  "node_modules/.cache/codex-deck/unit-test-times.json",
);

function readTimes() {
  try {
    return JSON.parse(readFileSync(timesFile, "utf8"));
  } catch {
    return {};
  }
}

// Files run a few at a time in the order given, so one slow file started
// last decides when the run ends: start the slowest first (files not timed
// yet before them), then the rest by name.
const times = readTimes();
const timeOf = (file) => times[relative(process.cwd(), file)] ?? Infinity;
const testFiles = collectTestFiles(testsDirectory).sort(
  (a, b) => timeOf(b) - timeOf(a) || a.localeCompare(b),
);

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

// Avoid cmd.exe's command-line limit and keep paths with spaces as one argument.
const result = spawnSync(
  process.execPath,
  [
    fileURLToPath(import.meta.resolve("tsx/cli")),
    "--tsconfig",
    "tsconfig.test.json",
    "--test",
    "--test-concurrency=4",
    "--test-reporter=spec",
    "--test-reporter-destination=stdout",
    "--test-reporter=./scripts/unit-test-timings.mjs",
    "--test-reporter-destination=stderr",
    ...testFiles.map((file) => relative(process.cwd(), file)),
  ],
  {
    stdio: "inherit",
    env: {
      ...testEnv,
      CODEX_DECK_BROWSER_STATE_DIR: browserStateDir,
      CODEX_DECK_UNIT_TIMES: timesFile,
    },
  },
);

if (!process.env.CODEX_DECK_BROWSER_STATE_DIR)
  rmSync(browserStateDir, { recursive: true, force: true });

if (result.error) {
  throw result.error;
}

process.exit(result.status ?? 1);
