import {
  cp,
  lstat,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { writeFileAtomic } from "./atomic-file";

// Shared with native/windows-launcher. Only the tray's own Node child can
// request an update by exiting with this code after a graceful shutdown.
export const WINDOWS_TRAY_UPDATE_EXIT = 75;
const RELEASE_ID = /^(source|npm)-[a-f0-9]{32}$/;

// Copy only Deck build inputs. In particular a Parallels checkout can contain
// macOS native modules, local credentials and an entire tree of past builds.
const SOURCE_INPUTS = new Set([
  "api",
  "browser-control",
  "browser-extension",
  "builtin-plugins",
  "docs",
  "examples",
  "native",
  "plugin-sdk",
  "scripts",
  "server",
  "skills",
  "tests",
  "web",
  "wire",
  "LICENSE",
  "README.md",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.json",
  "tsconfig.sdk.json",
  "tsconfig.test.json",
]);
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "obj",
  "bin",
  "__pycache__",
]);

export async function copyWindowsBuildInputs(source: string, target: string) {
  // Copy one top-level entry at a time. fs.cp(source, target) would refuse
  // when a drive root is selected and the target lives on the same drive.
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (!SOURCE_INPUTS.has(entry.name) || entry.isSymbolicLink()) continue;
    await cp(join(source, entry.name), join(target, entry.name), {
      recursive: true,
      filter: async (path) => {
        const name = basename(path);
        if (
          name.startsWith(".") ||
          SKIP_DIRS.has(name) ||
          name === "config.toml"
        )
          return false;
        // Do not import junctions or symlinks from the other operating system.
        const info = await lstat(path);
        return info.isFile() || info.isDirectory();
      },
    });
  }
}

/** Each Windows update gets its own local working tree, including node_modules.
 * The last working tree stays intact until its replacement is listening. */
export class WindowsTrayUpdates {
  constructor(
    readonly stateDir: string,
    readonly releaseId: string | null,
  ) {
    if (releaseId && !RELEASE_ID.test(releaseId))
      throw new Error("Invalid tray release ID");
  }

  get settingsPath() {
    return join(
      this.releaseId
        ? join(this.stateDir, "releases", this.releaseId)
        : this.stateDir,
      "update-settings.json",
    );
  }

  async prepare(id: string): Promise<string> {
    if (!RELEASE_ID.test(id) || id === this.releaseId)
      throw new Error("Invalid tray release ID");
    const releases = join(this.stateDir, "releases");
    await mkdir(releases, { recursive: true });
    // Only remove completed, inactive Deck releases in this installation's
    // private directory. Locked files can wait until the next update.
    for (const item of await readdir(releases, { withFileTypes: true })) {
      if (
        !item.isDirectory() ||
        !RELEASE_ID.test(item.name) ||
        item.name === this.releaseId
      )
        continue;
      const old = join(releases, item.name);
      const managed = await stat(join(old, "update-settings.json")).catch(
        () => null,
      );
      if (managed?.isFile())
        await rm(old, { recursive: true, force: true }).catch(() => {});
    }
    const root = join(releases, id);
    await mkdir(root);
    return root;
  }

  async stage(
    id: string,
    project: string,
    settings: { method: "source" | "npm"; sourceRoot: string },
  ) {
    const entry = await readFile(join(project, "dist", "index.js"), "utf8");
    if (
      !entry.includes("CODEX_DECK_WINDOWS_UPDATE_DIR") ||
      !entry.includes("CODEX_DECK_READY")
    ) {
      throw new Error(
        "This build does not support Windows tray updates. The running version was kept.",
      );
    }
    if (!(await stat(join(project, "dist", "web", "index.html"))).isFile()) {
      throw new Error("The build is missing the Codex Deck web app.");
    }
    await writeFileAtomic(
      join(this.stateDir, "releases", id, "update-settings.json"),
      JSON.stringify(settings, null, 2) + "\n",
    );
    await writeFileAtomic(join(this.stateDir, "pending-release"), id + "\n");
  }

  // Called after the new server successfully binds, before telling the tray it
  // is ready. A failed trial leaves the previous pointer untouched.
  async markReady() {
    const active = join(this.stateDir, "active-release");
    if (this.releaseId) {
      await writeFileAtomic(active, this.releaseId + "\n");
    } else {
      await rm(active, { force: true });
    }
  }
}
