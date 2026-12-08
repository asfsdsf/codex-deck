import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";

/** Folders agent installers commonly use that a daemon's PATH may lack. */
function extraPathDirs(home: string): string[] {
  if (process.platform === "win32") {
    const appData = process.env.APPDATA;
    return appData ? [join(appData, "npm")] : [];
  }
  return [
    join(home, ".local", "bin"),
    join(home, ".bun", "bin"),
    join(home, ".npm-global", "bin"),
    join(home, ".cargo", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
}

/** PATH with the common install folders appended (never reordered). */
export function agentPath(env: NodeJS.ProcessEnv = process.env): string {
  const current = (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean);
  const seen = new Set(current);
  for (const dir of extraPathDirs(homedir()))
    if (!seen.has(dir)) {
      current.push(dir);
      seen.add(dir);
    }
  return current.join(delimiter);
}

/** `~` and `~/…` against the user's home; other paths unchanged. */
export function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/") || path.startsWith("~\\"))
    return join(homedir(), path.slice(2));
  return path;
}

function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    if (process.platform !== "win32") accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function windowsCandidates(path: string): string[] {
  if (process.platform !== "win32") return [path];
  const extensions = (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM")
    .split(";")
    .filter(Boolean);
  return /\.[A-Za-z0-9]+$/.test(path)
    ? [path]
    : [...extensions.map((ext) => path + ext.toLowerCase()), path];
}

/**
 * The executable a command names: a path (absolute, `~/…` or relative to the
 * Codex Deck process) as it is, a bare name through PATH. Null when nothing
 * runnable is there.
 */
export function resolveCommand(
  command: string,
  path: string = agentPath(),
): string | null {
  const trimmed = command.trim();
  if (!trimmed) return null;
  const expanded = expandHome(trimmed);
  if (isAbsolute(expanded) || /[\\/]/.test(expanded)) {
    for (const candidate of windowsCandidates(resolve(expanded)))
      if (isExecutableFile(candidate)) return candidate;
    return null;
  }
  for (const dir of path.split(delimiter).filter(Boolean))
    for (const candidate of windowsCandidates(join(dir, expanded)))
      if (isExecutableFile(candidate)) return candidate;
  return null;
}

/** Whether a folder exists; the reason when it does not. */
export function folderProblem(path: string): string | null {
  try {
    return statSync(expandHome(path)).isDirectory()
      ? null
      : "This path is not a folder.";
  } catch {
    return "This folder does not exist.";
  }
}
