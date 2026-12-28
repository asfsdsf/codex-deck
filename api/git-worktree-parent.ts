import { readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

const MAX_GIT_META_FILE_BYTES = 64 * 1024;
const MAX_GIT_CONFIG_BYTES = 256 * 1024;
const MAX_WALK_UP_DEPTH = 256;
const CACHE_TTL_MS = 5_000;
const MAX_CACHE_ENTRIES = 1024;
const BATCH_CONCURRENCY = 16;

interface CacheEntry {
  mainProject: string | null;
  expiresAt: number;
}

const worktreeParentCache = new Map<string, CacheEntry>();

export function clearGitWorktreeParentCache(): void {
  worktreeParentCache.clear();
}

async function canonicalPath(target: string): Promise<string> {
  try {
    return await realpath(target);
  } catch {
    return resolve(target);
  }
}

async function readSmallTextFile(
  filePath: string,
  maxBytes = MAX_GIT_META_FILE_BYTES,
): Promise<string | null> {
  try {
    const info = await stat(filePath);
    if (!info.isFile() || info.size > maxBytes) return null;
    return await readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

function unquoteGitConfigValue(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"')) {
    let out = "";
    for (let i = 1; i < trimmed.length; i += 1) {
      const ch = trimmed[i];
      if (ch === "\\" && i + 1 < trimmed.length) {
        out += trimmed[i + 1];
        i += 1;
      } else if (ch === '"') {
        break;
      } else {
        out += ch;
      }
    }
    return out.trim();
  }
  return trimmed.replace(/\s+[#;].*$/, "").trim();
}

/** Reads `core.worktree` from a Git repository config file, if configured. */
function parseGitConfigCoreWorktree(configContent: string): string | null {
  let inCoreSection = false;
  for (const rawLine of configContent.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    if (line.startsWith("[")) {
      inCoreSection = /^\[core\]$/i.test(line);
      continue;
    }
    if (!inCoreSection) continue;
    const match = /^worktree\s*=\s*(.+)$/i.exec(line);
    if (match?.[1]) {
      const value = unquoteGitConfigValue(match[1]);
      if (value) return value;
    }
  }
  return null;
}

async function detectGitWorktreeParentUncached(
  dirPath: string,
): Promise<string | null> {
  let current = resolve(dirPath);
  try {
    if (!(await stat(current)).isDirectory()) return null;
  } catch {
    return null;
  }
  let worktreeRoot: string | null = null;
  let gitFilePath: string | null = null;

  for (let depth = 0; depth < MAX_WALK_UP_DEPTH; depth += 1) {
    const candidate = join(current, ".git");
    try {
      const info = await stat(candidate);
      if (info.isDirectory()) {
        // Reached a normal repository root's .git directory: not a linked worktree.
        return null;
      }
      if (info.isFile()) {
        worktreeRoot = current;
        gitFilePath = candidate;
        break;
      }
      return null;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        return null;
      }
      const parent = dirname(current);
      if (parent === current) return null;
      current = parent;
    }
  }

  if (!worktreeRoot || !gitFilePath) return null;

  const gitFileContent = await readSmallTextFile(gitFilePath);
  if (!gitFileContent) return null;
  const firstLine = gitFileContent.split(/\r?\n/, 1)[0] ?? "";
  const gitDirMatch = /^gitdir:\s*(.+)$/.exec(firstLine);
  const rawGitDir = gitDirMatch?.[1]?.trim();
  if (!rawGitDir) return null;

  const gitDir = isAbsolute(rawGitDir)
    ? resolve(rawGitDir)
    : resolve(worktreeRoot, rawGitDir);

  // Only linked worktrees have a `commondir` file pointing to the shared .git dir.
  // Submodules and `--separate-git-dir` checkouts do not.
  const commonDirContent = await readSmallTextFile(join(gitDir, "commondir"));
  if (!commonDirContent) return null;
  const rawCommonDir = commonDirContent
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (!rawCommonDir) return null;

  const commonDir = isAbsolute(rawCommonDir)
    ? resolve(rawCommonDir)
    : resolve(gitDir, rawCommonDir);

  try {
    const commonInfo = await stat(commonDir);
    if (!commonInfo.isDirectory()) return null;
  } catch {
    return null;
  }

  const [canonicalGitDir, canonicalCommonDir] = await Promise.all([
    canonicalPath(gitDir),
    canonicalPath(commonDir),
  ]);
  if (canonicalGitDir === canonicalCommonDir) return null;

  const configContent = await readSmallTextFile(
    join(canonicalCommonDir, "config"),
    MAX_GIT_CONFIG_BYTES,
  );
  const coreWorktree = configContent
    ? parseGitConfigCoreWorktree(configContent)
    : null;

  const mainCandidate = coreWorktree
    ? isAbsolute(coreWorktree)
      ? resolve(coreWorktree)
      : resolve(canonicalCommonDir, coreWorktree)
    : basename(canonicalCommonDir) === ".git"
      ? dirname(canonicalCommonDir)
      : canonicalCommonDir;

  const [canonicalMain, canonicalWorktreeRoot, canonicalDir] =
    await Promise.all([
      canonicalPath(mainCandidate),
      canonicalPath(worktreeRoot),
      canonicalPath(dirPath),
    ]);

  if (
    canonicalMain === canonicalWorktreeRoot ||
    canonicalMain === canonicalDir
  ) {
    return null;
  }

  return canonicalMain;
}

/**
 * If `dirPath` lies inside a linked Git worktree, returns the canonical path
 * of its main repository directory; otherwise returns `null`.
 */
export async function resolveGitWorktreeParent(
  dirPath: string,
): Promise<string | null> {
  const trimmed = dirPath.trim();
  if (!trimmed) return null;

  const key = resolve(trimmed);
  const now = Date.now();
  const cached = worktreeParentCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.mainProject;
  }

  const mainProject = await detectGitWorktreeParentUncached(key);
  if (worktreeParentCache.size >= MAX_CACHE_ENTRIES) {
    worktreeParentCache.clear();
  }
  worktreeParentCache.set(key, {
    mainProject,
    expiresAt: Date.now() + CACHE_TTL_MS,
  });
  return mainProject;
}

/**
 * Resolves linked Git worktree parents for a batch of project paths.
 * When a main repository also appears in `projects` under a symlinked path
 * (e.g. `/tmp/...` vs `/private/tmp/...`), maps the worktree parent to that
 * existing project path so both land in the same group.
 */
export async function resolveGitWorktreeParents(
  projects: Iterable<string>,
): Promise<Map<string, string>> {
  const unique = [
    ...new Set([...projects].map((project) => project.trim()).filter(Boolean)),
  ];
  if (unique.length === 0) return new Map();

  const rawParents = new Map<string, string>();
  const nonWorktrees: string[] = [];

  let nextIndex = 0;
  await Promise.all(
    Array.from(
      { length: Math.min(BATCH_CONCURRENCY, unique.length) },
      async () => {
        while (nextIndex < unique.length) {
          const project = unique[nextIndex++];
          const parent = await resolveGitWorktreeParent(project);
          if (parent && parent !== project) {
            rawParents.set(project, parent);
          } else {
            nonWorktrees.push(project);
          }
        }
      },
    ),
  );

  if (rawParents.size === 0) return rawParents;

  const existingByCanonical = new Map<string, string>();
  await Promise.all(
    nonWorktrees.map(async (project) => {
      const canonical = await canonicalPath(project);
      if (!existingByCanonical.has(canonical) || project === canonical) {
        existingByCanonical.set(canonical, project);
      }
    }),
  );

  const resolved = new Map<string, string>();
  for (const [project, canonicalMain] of rawParents) {
    const matched = existingByCanonical.get(canonicalMain) ?? canonicalMain;
    if (matched && matched !== project) {
      resolved.set(project, matched);
    }
  }
  return resolved;
}
