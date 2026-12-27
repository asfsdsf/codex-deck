import { constants, type Stats } from "node:fs";
import { lstat, open, readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { PluginError } from "../../api/plugins/errors";
import type { PluginDefinition, ServiceObject } from "../../api/plugins/types";
import {
  isGitMetadataName,
  isPathWithinDirectory,
  splitPathSegments,
} from "../../api/path-utils";
import { registerWorkspaceFileRoutes } from "../../api/server/workspace-file-routes";
import {
  optionalCount,
  optionalText,
  requiredText,
  serviceInput,
  sessionCwd,
} from "../panes/service-input";
import type {
  FilesService,
  WorkspaceEntry,
  WorkspaceFileContent,
} from "../panes/service-types";
import { workspaceChanged, type PaneServerDeps } from "../server-context";

export const FILES_SERVICE_METHODS = ["list", "stat", "read"] as const;
export const FILES_LIST_LIMIT = 1000;
export const FILES_READ_DEFAULT_BYTES = 256 * 1024;
export const FILES_READ_MAX_BYTES = 2 * 1024 * 1024;

const outside = () =>
  new PluginError(
    "not-permitted",
    "The path is outside the session's project directory.",
  );

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

function entryType(info: Stats): WorkspaceEntry["type"] {
  if (info.isSymbolicLink()) return "symlink";
  if (info.isDirectory()) return "directory";
  if (info.isFile()) return "file";
  return "other";
}

function toEntry(path: string, info: Stats): WorkspaceEntry {
  return {
    name: path.split("/").at(-1) ?? "",
    path,
    type: entryType(info),
    size: info.size,
    modifiedAt: Math.round(info.mtimeMs),
  };
}

/** `path` of `target` relative to `root`, with "/" separators. */
function relativePath(root: string, target: string): string {
  return relative(root, target).split(sep).join("/");
}

/**
 * Resolve `requested` inside the session cwd. Rejects absolute paths, Git
 * metadata and anything whose real path (after symbolic links) leaves it.
 */
async function confine(
  cwd: string,
  requested: string,
): Promise<{ root: string; real: string; path: string }> {
  if (
    requested.includes("\0") ||
    isAbsolute(requested) ||
    /^[a-z]:/i.test(requested)
  )
    throw new PluginError(
      "invalid-input",
      "Paths are relative to the session's project directory.",
    );
  if (splitPathSegments(requested).some(isGitMetadataName))
    throw new PluginError("not-permitted", "Git metadata cannot be read.");
  let root: string;
  try {
    root = await realpath(cwd);
  } catch {
    throw new PluginError("conflict", "Project directory is unavailable.");
  }
  const target = resolve(root, requested);
  if (!isPathWithinDirectory(target, root)) throw outside();
  let real: string;
  try {
    real = await realpath(target);
  } catch (error) {
    if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR")
      throw new PluginError("not-found", "File not found.");
    throw error;
  }
  if (!isPathWithinDirectory(real, root)) throw outside();
  const path = relativePath(root, real);
  if (splitPathSegments(path).some(isGitMetadataName))
    throw new PluginError("not-permitted", "Git metadata cannot be read.");
  return { root, real, path };
}

/** UTF-8 text, allowing a sequence cut at the end of a truncated read. */
function decodeText(bytes: Buffer, truncated: boolean): string | null {
  if (bytes.includes(0)) return null;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (let cut = 0; cut <= (truncated ? 3 : 0); cut++) {
    try {
      return decoder.decode(bytes.subarray(0, bytes.length - cut));
    } catch {
      // Try without the last bytes of a split character.
    }
  }
  return null;
}

function filesService(deps: PaneServerDeps): FilesService {
  const cwdOf = (threadId: string) =>
    sessionCwd(deps.resolveSessionProjectPath, threadId);
  return {
    list: async (params) => {
      const input = serviceInput(params);
      const cwd = await cwdOf(requiredText(input, "threadId", 256));
      const { root, real, path } = await confine(
        cwd,
        optionalText(input, "path") ?? "",
      );
      if (!(await stat(real)).isDirectory())
        throw new PluginError("invalid-input", "The path is not a directory.");
      const names = (await readdir(real))
        .filter((name) => !isGitMetadataName(name))
        .sort((left, right) => left.localeCompare(right));
      const entries: WorkspaceEntry[] = [];
      for (const name of names.slice(0, FILES_LIST_LIMIT)) {
        const info = await lstat(join(real, name)).catch(() => null);
        if (info)
          entries.push(toEntry(relativePath(root, join(real, name)), info));
      }
      return {
        path,
        entries,
        truncated: names.length > FILES_LIST_LIMIT,
      };
    },
    stat: async (params) => {
      const input = serviceInput(params);
      const cwd = await cwdOf(requiredText(input, "threadId", 256));
      // Symbolic links inside the cwd are resolved and describe their target.
      const { real, path } = await confine(cwd, requiredText(input, "path"));
      return toEntry(path, await stat(real));
    },
    read: async (params): Promise<WorkspaceFileContent> => {
      const input = serviceInput(params);
      const cwd = await cwdOf(requiredText(input, "threadId", 256));
      const maxBytes = Math.min(
        optionalCount(input, "maxBytes") ?? FILES_READ_DEFAULT_BYTES,
        FILES_READ_MAX_BYTES,
      );
      const { real, path } = await confine(cwd, requiredText(input, "path"));
      // Opening a FIFO or device would block, so only regular files open.
      if (!(await stat(real)).isFile())
        throw new PluginError("invalid-input", "The path is not a file.");
      // The real path has no links left; refuse one swapped in since.
      const handle = await open(
        real,
        constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
      );
      try {
        const info = await handle.stat();
        if (!info.isFile())
          throw new PluginError("invalid-input", "The path is not a file.");
        const length = Math.min(info.size, maxBytes);
        const bytes = Buffer.alloc(length);
        let offset = 0;
        while (offset < length) {
          const { bytesRead } = await handle.read(
            bytes,
            offset,
            length - offset,
            offset,
          );
          if (bytesRead === 0) break;
          offset += bytesRead;
        }
        const read = bytes.subarray(0, offset);
        const truncated = info.size > offset;
        const text = decodeText(read, truncated);
        return {
          path,
          size: info.size,
          content: text ?? read.toString("base64"),
          encoding: text === null ? "base64" : "utf8",
          truncated,
        };
      } finally {
        await handle.close();
      }
    },
  };
}

/**
 * The Files built-in: the workspace write routes (mounted at
 * /api/plugins/codex-deck.files/routes) and the read-only `files` service,
 * confined to the session cwd. Saves and uploads publish
 * `workspace/files-changed`.
 */
export function filesServer(deps: PaneServerDeps): PluginDefinition {
  return {
    provides: ["files"],
    apply(ctx) {
      registerWorkspaceFileRoutes(ctx.routes, {
        resolveSessionProjectPath: deps.resolveSessionProjectPath,
        resolveWorkflowProjectPath: deps.resolveWorkflowProjectPath,
        workflowRouteUnavailable: deps.workflowRouteUnavailable,
        onChanged: workspaceChanged(deps),
      });
      ctx.provide("files", filesService(deps) as unknown as ServiceObject, {
        expose: FILES_SERVICE_METHODS,
      });
    },
  };
}
