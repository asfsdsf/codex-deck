/**
 * Runs of consecutive default messages in a conversation, the unit the line
 * above them folds. The canvas splits default messages at page boundaries
 * for rendering; a run spans those pages and is folded as a whole.
 */
export interface DefaultRunEntry {
  entryKey: string;
  group: "default" | "important";
}

export interface DefaultRuns<T extends DefaultRunEntry> {
  runKeyByEntry: Map<string, string>;
  entriesByRun: Map<string, T[]>;
}

/**
 * Group `entries` (in conversation order) into runs of default entries.
 * A run keeps the key it had in `previous` when it grows at either end (an
 * earlier history window loading, a new tool call), so it stays folded or
 * unfolded as the reader left it.
 */
export function buildDefaultRuns<T extends DefaultRunEntry>(
  entries: readonly T[],
  previous?: ReadonlyMap<string, string>,
): DefaultRuns<T> {
  const runKeyByEntry = new Map<string, string>();
  const entriesByRun = new Map<string, T[]>();
  let run: T[] = [];

  const flush = () => {
    if (run.length === 0) return;
    const retained = run
      .map((entry) => previous?.get(entry.entryKey))
      .find((key) => key !== undefined && !entriesByRun.has(key));
    const key = retained ?? `run:${run[0].entryKey}`;
    entriesByRun.set(key, run);
    for (const entry of run) runKeyByEntry.set(entry.entryKey, key);
    run = [];
  };

  for (const entry of entries) {
    if (entry.group === "default") run.push(entry);
    else flush();
  }
  flush();
  return { runKeyByEntry, entriesByRun };
}

/** How long a run has been going: "8s", "1m 5s", "1h 2m". */
export function formatRunElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
