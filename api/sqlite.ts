type SqliteModule = typeof import("node:sqlite");

function builtinSqlite(): SqliteModule | undefined {
  try {
    return process.getBuiltinModule?.("node:sqlite");
  } catch {
    return undefined;
  }
}

// Windows does not ship a sqlite3 executable. Keep the CLI fallback on older
// Node releases and the existing subprocess behavior on macOS and Linux.
export const WindowsDatabase =
  process.platform === "win32" ? builtinSqlite()?.DatabaseSync : undefined;

let sqlite: Promise<SqliteModule | null> | undefined;

/**
 * `node:sqlite`, or null on Node versions without it. It only exists under
 * its `node:` name, which bundlers strip from literal imports, so it is
 * loaded through `process.getBuiltinModule` or a computed specifier.
 */
export function loadSqlite(): Promise<SqliteModule | null> {
  sqlite ??= (async () => {
    const builtin = builtinSqlite();
    if (builtin?.DatabaseSync) return builtin;
    const specifier = ["node", "sqlite"].join(":");
    const module = (await import(specifier)) as SqliteModule;
    return module?.DatabaseSync ? module : null;
  })().catch(() => null);
  return sqlite;
}
