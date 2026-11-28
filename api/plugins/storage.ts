/**
 * File-backed key/value storage for one plugin. Each key lives in its own
 * JSON file (`{ "rev", "key", "value" }`); writes are atomic (temp file +
 * rename) and serialized both within this process (a promise chain per key)
 * and across processes (a directory lock shared by the whole store).
 */
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import type { Dirent } from "node:fs";
import { join } from "node:path";
import { PluginError } from "./errors";
import { withDirectoryLock, writeFileAtomic } from "./fs-lock";
import type { Json, PluginStorage, StoredValue } from "./types";

export interface PluginStorageOptions {
  /** Largest serialized value accepted by `set`/`update` (default 4 MiB). */
  maxValueBytes?: number;
}

const MAX_KEY_LENGTH = 200;
/** Longer encoded names fall back to a hash so filenames stay < 255 bytes. */
const MAX_FILE_STEM = 200;
const UPDATE_ATTEMPTS = 20;
const LOCK_DIR = ".lock";
const SUFFIX = ".json";
/** encodeURIComponent always escapes "#", so plain names never start with it. */
const HASHED_PREFIX = "#";
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;

interface Entry {
  rev: number;
  value: Json;
}

type Loaded =
  | { kind: "missing" }
  | { kind: "corrupt" }
  | { kind: "ok"; entry: Entry };

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

function isValidKey(key: unknown): key is string {
  if (typeof key !== "string") return false;
  if (key.length === 0 || key.length > MAX_KEY_LENGTH) return false;
  if (CONTROL_CHARACTERS.test(key)) return false;
  try {
    encodeURIComponent(key); // throws on lone surrogates
    return true;
  } catch {
    return false;
  }
}

function assertKey(key: unknown): asserts key is string {
  if (!isValidKey(key)) {
    throw new PluginError(
      "invalid-input",
      `Storage keys must be 1-${MAX_KEY_LENGTH} characters without control characters.`,
      { key: typeof key === "string" ? key : null },
    );
  }
}

function assertIfRev(
  value: unknown,
  allowNull: boolean,
): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null && allowNull) return null;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return value;
  }
  throw new PluginError(
    "invalid-input",
    allowNull
      ? "ifRev must be a revision number or null."
      : "ifRev must be a revision number.",
  );
}

/**
 * encodeURIComponent, plus "*" (not allowed in Windows filenames) and A-Z so
 * keys differing only in case stay distinct on case-insensitive filesystems.
 */
function fileStem(key: string): string {
  let stem = "";
  for (const char of key) {
    stem += /[A-Z*]/.test(char)
      ? `%${char.charCodeAt(0).toString(16).toUpperCase()}`
      : encodeURIComponent(char);
  }
  if (stem.length <= MAX_FILE_STEM) return stem;
  return HASHED_PREFIX + createHash("sha256").update(key).digest("hex");
}

function corrupt(key: string): PluginError {
  return new PluginError(
    "internal",
    `Stored value for key "${key}" is corrupt.`,
    { key },
  );
}

function conflict(key: string, rev: number | null): PluginError {
  return new PluginError(
    "conflict",
    rev === null
      ? `Storage key "${key}" does not exist.`
      : `Storage key "${key}" is at revision ${rev}.`,
    { rev },
  );
}

function parseEntry(key: string, raw: string): Entry | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const record = parsed as { rev?: unknown; key?: unknown; value?: unknown };
  if (
    typeof record.rev !== "number" ||
    !Number.isSafeInteger(record.rev) ||
    record.rev < 1 ||
    !("value" in record) ||
    (record.key !== undefined && record.key !== key)
  ) {
    return null;
  }
  return { rev: record.rev, value: record.value as Json };
}

async function loadEntry(key: string, file: string): Promise<Loaded> {
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return { kind: "missing" };
    throw error;
  }
  const entry = parseEntry(key, raw);
  return entry ? { kind: "ok", entry } : { kind: "corrupt" };
}

function serializeValue(key: string, value: unknown, maxBytes: number): string {
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch (error) {
    throw new PluginError(
      "invalid-input",
      `Value for storage key "${key}" is not JSON-serializable: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  if (text === undefined) {
    throw new PluginError(
      "invalid-input",
      `Value for storage key "${key}" is not JSON-serializable.`,
    );
  }
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > maxBytes) {
    throw new PluginError(
      "invalid-input",
      `Value for storage key "${key}" is ${bytes} bytes; the limit is ${maxBytes}.`,
      { bytes, maxBytes },
    );
  }
  return text;
}

function updateBackoffMs(attempt: number): number {
  return Math.random() * Math.min(200, 5 * 2 ** attempt);
}

export function createPluginStorage(
  dir: string,
  options: PluginStorageOptions = {},
): PluginStorage {
  const maxValueBytes = options.maxValueBytes ?? 4 * 1024 * 1024;
  const lockDir = join(dir, LOCK_DIR);
  const chains = new Map<string, Promise<void>>();

  const fileFor = (key: string): string => join(dir, fileStem(key) + SUFFIX);

  /** Run `work` after every earlier operation on `key` in this process. */
  function serialize<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = chains.get(key) ?? Promise.resolve();
    const result = previous.then(work);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    chains.set(key, tail);
    void tail.then(() => {
      if (chains.get(key) === tail) chains.delete(key);
    });
    return result;
  }

  async function locked<T>(work: () => Promise<T>): Promise<T> {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    return withDirectoryLock(lockDir, work);
  }

  /** Compare-and-write. `expected` undefined = unconditional. */
  function write(
    key: string,
    expected: number | null | undefined,
    text: string,
  ): Promise<number> {
    return locked(async () => {
      const file = fileFor(key);
      const loaded = await loadEntry(key, file);
      // An unconditional write may replace a corrupt entry; nothing else may.
      if (loaded.kind === "corrupt" && expected !== undefined) {
        throw corrupt(key);
      }
      const currentRev = loaded.kind === "ok" ? loaded.entry.rev : null;
      if (expected !== undefined && expected !== currentRev) {
        throw conflict(key, currentRev);
      }
      const rev = (currentRev ?? 0) + 1;
      await writeFileAtomic(
        file,
        `{"rev":${rev},"key":${JSON.stringify(key)},"value":${text}}\n`,
        0o600,
      );
      return rev;
    });
  }

  /**
   * Compare-and-delete. With `strict`, a missing key counts as a conflict
   * (used by `update`, whose function saw the key present).
   */
  function remove(
    key: string,
    expected: number | undefined,
    strict: boolean,
  ): Promise<boolean> {
    return locked(async () => {
      const file = fileFor(key);
      const loaded = await loadEntry(key, file);
      if (loaded.kind === "missing") {
        if (strict) throw conflict(key, null);
        return false;
      }
      if (expected !== undefined) {
        if (loaded.kind === "corrupt") throw corrupt(key);
        if (loaded.entry.rev !== expected) {
          throw conflict(key, loaded.entry.rev);
        }
      }
      await rm(file, { force: true });
      return true;
    });
  }

  async function keyFromHashedFile(
    file: string,
    stem: string,
  ): Promise<string | null> {
    try {
      const parsed = JSON.parse(await readFile(file, "utf8")) as {
        key?: unknown;
      };
      const key = parsed?.key;
      return isValidKey(key) && fileStem(key) === stem ? key : null;
    } catch {
      return null;
    }
  }

  function keyFromStem(stem: string): string | null {
    try {
      const key = decodeURIComponent(stem);
      // Only canonical names: ignore files this store would not have written.
      return isValidKey(key) && fileStem(key) === stem ? key : null;
    } catch {
      return null;
    }
  }

  return {
    async get<T = Json>(key: string): Promise<StoredValue<T> | null> {
      assertKey(key);
      const loaded = await loadEntry(key, fileFor(key));
      if (loaded.kind === "missing") return null;
      if (loaded.kind === "corrupt") throw corrupt(key);
      return { value: loaded.entry.value as T, rev: loaded.entry.rev };
    },

    async set<T = Json>(
      key: string,
      value: T,
      options: { ifRev?: number | null } = {},
    ): Promise<number> {
      assertKey(key);
      const expected = assertIfRev(options?.ifRev, true);
      const text = serializeValue(key, value, maxValueBytes);
      return serialize(key, () => write(key, expected, text));
    },

    /**
     * Optimistic compare-and-swap: `fn` runs outside the cross-process lock
     * and may run more than once when another process writes the key in
     * between. It must not write the same key itself.
     */
    async update<T = Json>(
      key: string,
      fn: (current: T | undefined) => T | undefined | Promise<T | undefined>,
    ): Promise<StoredValue<T> | null> {
      assertKey(key);
      if (typeof fn !== "function") {
        throw new PluginError("invalid-input", "update needs a function.");
      }
      return serialize(key, async () => {
        let lastConflict: unknown = null;
        for (let attempt = 0; attempt < UPDATE_ATTEMPTS; attempt += 1) {
          if (attempt > 0) await sleep(updateBackoffMs(attempt));
          const loaded = await loadEntry(key, fileFor(key));
          if (loaded.kind === "corrupt") throw corrupt(key);
          const current = loaded.kind === "ok" ? loaded.entry : null;
          const next = await fn(current?.value as T | undefined);
          try {
            if (next === undefined) {
              if (current === null) return null;
              await remove(key, current.rev, true);
              return null;
            }
            const text = serializeValue(key, next, maxValueBytes);
            const rev = await write(key, current?.rev ?? null, text);
            return { value: next, rev };
          } catch (error) {
            if (!(error instanceof PluginError && error.code === "conflict")) {
              throw error;
            }
            lastConflict = error.details;
          }
        }
        throw new PluginError(
          "conflict",
          `Gave up updating storage key "${key}" after ${UPDATE_ATTEMPTS} conflicting writes.`,
          lastConflict,
        );
      });
    },

    async delete(
      key: string,
      options: { ifRev?: number } = {},
    ): Promise<boolean> {
      assertKey(key);
      const expected = assertIfRev(options?.ifRev, false) ?? undefined;
      return serialize(key, async () => {
        // Avoid creating the directory (and taking the lock) for nothing.
        if ((await loadEntry(key, fileFor(key))).kind === "missing") {
          return false;
        }
        return remove(key, expected, false);
      });
    },

    async list(prefix = ""): Promise<string[]> {
      if (typeof prefix !== "string") {
        throw new PluginError("invalid-input", "list prefix must be a string.");
      }
      let entries: Dirent[];
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch (error) {
        if (errorCode(error) === "ENOENT") return [];
        throw error;
      }
      const keys: string[] = [];
      for (const entry of entries) {
        // Skips temp files (".tmp"), the lock directory and anything foreign.
        if (!entry.isFile() || !entry.name.endsWith(SUFFIX)) continue;
        const stem = entry.name.slice(0, -SUFFIX.length);
        const key = stem.startsWith(HASHED_PREFIX)
          ? await keyFromHashedFile(join(dir, entry.name), stem)
          : keyFromStem(stem);
        if (key !== null && key.startsWith(prefix)) keys.push(key);
      }
      return keys.sort();
    },
  };
}
