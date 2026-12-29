import { execFileSync, spawnSync } from "node:child_process";

const database =
  process.platform === "win32"
    ? process.getBuiltinModule?.("node:sqlite")?.DatabaseSync
    : undefined;
export const hasSqlite =
  Boolean(database) || spawnSync("sqlite3", ["-version"]).status === 0;

/** Set up a fixture or read one SELECT without requiring sqlite3.exe. */
export function sqliteFixture(path: string, sql: string): string {
  if (!database)
    return execFileSync("sqlite3", [path, sql], { encoding: "utf8" }).trim();
  const db = new database(path);
  try {
    if (/^\s*SELECT/i.test(sql))
      return db
        .prepare(sql)
        .all()
        .map((row) => Object.values(row).join("|"))
        .join("\n");
    db.exec(sql);
    return "";
  } finally {
    db.close();
  }
}
