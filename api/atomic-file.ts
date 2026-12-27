import { randomBytes } from "node:crypto";
import { chmod, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const RENAME_RETRY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);

/** Returns false if a compare-and-save check rejects the replacement. */
export async function renameReplacing(
  from: string,
  to: string,
  canReplace?: () => Promise<boolean>,
): Promise<boolean> {
  // Windows refuses to replace a file that another process has open; retry.
  for (let attempt = 0; ; attempt += 1) {
    // The destination may have been edited while we waited for the handle.
    if (canReplace && !(await canReplace())) return false;
    try {
      await rename(from, to);
      return true;
    } catch (error) {
      const retry =
        process.platform === "win32" &&
        attempt < 10 &&
        RENAME_RETRY_CODES.has((error as NodeJS.ErrnoException).code ?? "");
      if (!retry) throw error;
      await sleep(10 * (attempt + 1));
    }
  }
}

/**
 * Replace `path` with `data` atomically: readers see the old or the new
 * contents, never a partial file. `mode` (when given) applies to the new file.
 */
export async function writeFileAtomic(
  path: string,
  data: string,
  mode?: number,
): Promise<void> {
  const temp = join(
    dirname(path),
    `.${basename(path)}.${randomBytes(6).toString("hex")}.tmp`,
  );
  try {
    await writeFile(temp, data, { flag: "wx", mode: mode ?? 0o666 });
    if (mode !== undefined) await chmod(temp, mode);
    await renameReplacing(temp, path);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}
