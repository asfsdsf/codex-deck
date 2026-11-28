/**
 * Read-only access to a Codex home's state DB (`state_<n>.sqlite`) through
 * `node:sqlite`, plus the small config.toml reads the core needs. Everything
 * here degrades to `null`: the DB is an optional index, never required.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";

type SqliteModule = typeof import("node:sqlite");

const STATE_DB = /^state_(\d+)\.sqlite$/i;
const LEGACY_STATE_DB = "state.sqlite";
/** Readers never wait long: Codex keeps the DB in WAL mode. */
const BUSY_TIMEOUT_MS = 250;

let sqlite: Promise<SqliteModule | null> | undefined;

/**
 * `node:sqlite`, or null on Node versions without it. It only exists under
 * its `node:` name, which bundlers strip from literal imports, so it is
 * loaded through `process.getBuiltinModule` or a computed specifier.
 */
export function loadSqlite(): Promise<SqliteModule | null> {
  sqlite ??= (async () => {
    try {
      const builtin = process.getBuiltinModule?.("node:sqlite");
      if (builtin?.DatabaseSync) return builtin;
    } catch {
      /* Older Node: try the import below. */
    }
    const specifier = ["node", "sqlite"].join(":");
    const module = (await import(specifier)) as SqliteModule;
    return module?.DatabaseSync ? module : null;
  })().catch(() => null);
  return sqlite;
}

/** A top-level `key = "value"` (or single-quoted) string from TOML text. */
export function topLevelTomlString(toml: string, key: string): string | null {
  const pattern = new RegExp(
    `^${key}\\s*=\\s*(?:"((?:\\\\.|[^"\\\\])*)"|'([^']*)')\\s*(?:#.*)?$`,
  );
  for (const raw of toml.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) break;
    const match = pattern.exec(line);
    if (!match) continue;
    if (match[2] !== undefined) return match[2];
    try {
      return JSON.parse(`"${match[1]}"`) as string;
    } catch {
      return null;
    }
  }
  return null;
}

export async function readConfigToml(home: string): Promise<string> {
  return readFile(join(home, "config.toml"), "utf8").catch(() => "");
}

/** Modification time of the home's config.toml (0 when missing). */
export async function configVersion(home: string): Promise<number> {
  return (
    (await stat(join(home, "config.toml")).catch(() => null))?.mtimeMs ?? 0
  );
}

function resolveHomePath(value: string, home: string): string {
  const trimmed = value.trim();
  if (trimmed === "~") return homedir();
  if (trimmed.startsWith("~/")) return join(homedir(), trimmed.slice(2));
  return isAbsolute(trimmed) ? trimmed : resolve(home, trimmed);
}

/** Where Codex keeps its SQLite files, as storage resolves it. */
async function sqliteHome(home: string): Promise<string> {
  const env = process.env.CODEX_SQLITE_HOME?.trim();
  if (env) return resolveHomePath(env, home);
  const configured = topLevelTomlString(
    await readConfigToml(home),
    "sqlite_home",
  );
  return configured ? resolveHomePath(configured, home) : home;
}

/** The newest `state_<n>.sqlite` of the home (or the legacy name). */
export async function stateDbPath(home: string): Promise<string | null> {
  const directory = await sqliteHome(home);
  let best: { version: number; path: string } | null = null;
  for (const entry of await readdir(directory, { withFileTypes: true }).catch(
    () => [],
  )) {
    const match = entry.isFile() ? STATE_DB.exec(entry.name) : null;
    if (!match) continue;
    const version = Number.parseInt(match[1], 10);
    if (Number.isFinite(version) && (!best || version > best.version))
      best = { version, path: join(directory, entry.name) };
  }
  if (best) return best.path;
  const legacy = join(directory, LEGACY_STATE_DB);
  return (await stat(legacy).catch(() => null))?.isFile() ? legacy : null;
}

/**
 * Run `read` on the home's state DB opened read-only. Returns null when
 * `node:sqlite` or the DB is unavailable, or when the read fails (locked,
 * corrupt, older schema).
 */
export async function withStateDb<T>(
  home: string,
  read: (db: DatabaseSync) => T,
): Promise<T | null> {
  const module = await loadSqlite();
  if (!module) return null;
  const path = await stateDbPath(home);
  if (!path) return null;
  let db: DatabaseSync | undefined;
  try {
    db = new module.DatabaseSync(path, {
      readOnly: true,
      timeout: BUSY_TIMEOUT_MS,
    });
    return read(db);
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      /* Already closed. */
    }
  }
}

/** Column names of a table, empty when it does not exist. */
export function tableColumns(db: DatabaseSync, table: string): Set<string> {
  return new Set(
    db
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .map((row) => String((row as { name?: unknown }).name)),
  );
}

/** Seconds or milliseconds to milliseconds; null when absent. */
export function timeMs(value: unknown): number | null {
  if (typeof value === "bigint") value = Number(value);
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0)
    return null;
  return value < 1e12 ? value * 1000 : value;
}
