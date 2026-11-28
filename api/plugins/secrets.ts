/**
 * Per-plugin secrets: one JSON object file `{ name: value }`, readable only by
 * the owner (0600, parent directory 0700). Writes are atomic and serialized
 * across processes by a directory lock next to the file.
 */
import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { PluginError } from "./errors";
import { withDirectoryLock, writeFileAtomic } from "./fs-lock";
import type { PluginSecrets } from "./types";

const NAME_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;

function assertName(name: unknown): asserts name is string {
  if (typeof name !== "string" || !NAME_PATTERN.test(name)) {
    throw new PluginError(
      "invalid-input",
      "Secret names must be 1-100 characters of A-Z, a-z, 0-9, '.', '_' or '-'.",
      { name: typeof name === "string" ? name : null },
    );
  }
}

/** A Map, so names such as "__proto__" or "constructor" are plain keys. */
async function readSecrets(file: string): Promise<Map<string, string>> {
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new PluginError("internal", `Secrets file ${file} is corrupt.`);
  }
  const secrets = new Map<string, string>();
  for (const [name, value] of Object.entries(parsed)) {
    if (typeof value !== "string") {
      throw new PluginError("internal", `Secrets file ${file} is corrupt.`);
    }
    secrets.set(name, value);
  }
  return secrets;
}

export function createPluginSecrets(file: string): PluginSecrets {
  const lockDir = `${file}.lock`;
  let chain: Promise<void> = Promise.resolve();

  return {
    async get(name: string): Promise<string | undefined> {
      assertName(name);
      return (await readSecrets(file)).get(name);
    },

    async names(): Promise<string[]> {
      return [...(await readSecrets(file)).keys()].sort();
    },

    async set(name: string, value: string | null): Promise<void> {
      assertName(name);
      if (value !== null && typeof value !== "string") {
        throw new PluginError(
          "invalid-input",
          "Secret values must be strings (or null to delete).",
        );
      }
      const run = chain.then(async () => {
        await mkdir(dirname(file), { recursive: true, mode: 0o700 });
        await withDirectoryLock(lockDir, async () => {
          const secrets = await readSecrets(file);
          if (value === null) {
            if (!secrets.delete(name)) return;
          } else {
            if (secrets.get(name) === value) return;
            secrets.set(name, value);
          }
          const sorted = [...secrets].sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          );
          await writeFileAtomic(
            file,
            `${JSON.stringify(Object.fromEntries(sorted), null, 2)}\n`,
            0o600,
          );
        });
      });
      chain = run.catch(() => undefined);
      return run;
    },
  };
}
