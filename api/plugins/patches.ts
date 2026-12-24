/**
 * The plugin patch files: `<home>/codex-deck/plugins.patch.jsonc` and, for
 * every home, `<main home>/codex-deck/global/plugins.patch.jsonc`. A file that
 * stops parsing keeps its last good contents, so a half-saved edit never
 * tears down running plugins.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  EMPTY_PATCH,
  PLUGIN_PATCH_FILE,
  parsePluginPatch,
  type PluginPatchDocument,
  type PluginPatchLayer,
} from "./composition";
import { PluginError } from "./errors";
import { withDirectoryLock, writeFileAtomic } from "./fs-lock";
import type { PluginScope } from "./types";

export interface PluginPatchFile {
  scope: PluginScope;
  file: string;
  exists: boolean;
  text: string;
  /** Changes with the contents; a save names the one it edited. */
  rev: string;
  error: string | null;
}

const revOf = (text: string) =>
  createHash("sha256").update(text).digest("hex").slice(0, 16);

export class PluginPatchStore {
  readonly file: string;
  private rev: string | null = null;
  private good: PluginPatchDocument = EMPTY_PATCH;
  private error: string | null = null;

  constructor(
    readonly scope: PluginScope,
    deckDir: string,
  ) {
    this.file = join(deckDir, PLUGIN_PATCH_FILE);
  }

  async read(): Promise<PluginPatchFile> {
    let text = "";
    let exists = true;
    try {
      text = await readFile(this.file, "utf8");
    } catch (error) {
      exists = false;
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        return {
          scope: this.scope,
          file: this.file,
          exists: true,
          text: "",
          rev: "",
          error: `Could not read the file: ${error instanceof Error ? error.message : String(error)}`,
        };
    }
    const rev = revOf(text);
    if (rev !== this.rev) {
      this.rev = rev;
      try {
        this.good = parsePluginPatch(text);
        this.error = null;
      } catch (error) {
        this.error = error instanceof Error ? error.message : String(error);
      }
    }
    return {
      scope: this.scope,
      file: this.file,
      exists,
      text,
      rev,
      error: this.error,
    };
  }

  /** The last contents that parsed. */
  async layer(): Promise<PluginPatchLayer & { error: string | null }> {
    const { error } = await this.read();
    return { scope: this.scope, file: this.file, patch: this.good, error };
  }

  /** Save edited text; empty text removes the file. */
  async write(text: string, expectedRev: string): Promise<void> {
    parsePluginPatch(text);
    await mkdir(dirname(this.file), { recursive: true });
    await withDirectoryLock(`${this.file}.lock`, async () => {
      if ((await this.read()).rev !== expectedRev)
        throw new PluginError(
          "conflict",
          "The patch file changed since you opened it. Reload it and apply your edit again.",
        );
      if (text.trim()) await writeFileAtomic(this.file, text, 0o600);
      else await rm(this.file, { force: true });
    });
  }
}
