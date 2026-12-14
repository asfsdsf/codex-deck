import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative } from "node:path";

/**
 * A node:test reporter that records how long each test file's tests took,
 * in the file named by CODEX_DECK_UNIT_TIMES, so run-unit-tests.mjs can
 * start the slowest files first next time. It prints nothing.
 */
export default async function* unitTestTimings(source) {
  const timesFile = process.env.CODEX_DECK_UNIT_TIMES;
  const spent = new Map();
  for await (const event of source) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    const { nesting, file, details } = event.data;
    if (nesting !== 0 || !file) continue;
    const key = relative(process.cwd(), file);
    spent.set(key, (spent.get(key) ?? 0) + (details?.duration_ms ?? 0));
  }
  if (!timesFile || spent.size === 0) return;
  let times = {};
  try {
    times = JSON.parse(readFileSync(timesFile, "utf8"));
  } catch {
    // First run, or an unreadable file: start over.
  }
  for (const [key, ms] of spent) times[key] = Math.round(ms);
  mkdirSync(dirname(timesFile), { recursive: true });
  writeFileSync(timesFile, `${JSON.stringify(times, null, 2)}\n`);
}
