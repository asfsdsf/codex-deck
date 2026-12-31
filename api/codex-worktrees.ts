import {
  copyWorkingChanges,
  gitText,
  readSessionBranches,
  repositoryRoot,
  runGit,
  switchLocalBranch,
  workingTreeGit,
  type SessionCheckout,
} from "./codex-worktree-git";
import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  realpath,
  rmdir,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { clearGitWorktreeParentCache } from "./git-worktree-parent";
import { renameReplacing } from "./atomic-file";
import { isPathWithinDirectory, pathKey } from "./path-utils";
import { CodexWorkspaceError } from "./codex-working-directory";
import type {
  CodexThreadSummary,
  CreateCodexThreadRequest,
  CreateCodexThreadResponse,
} from "./storage/runtime";

/**
 * Codex-compatible managed worktrees (upstream `codex-worktree` crate): detached
 * checkouts under `<root>/<4 hex>/<repository>` with a `codex-thread.json`
 * owner record in each worktree's Git directory. Git runs on the Deck backend
 * host. Workflow task worktrees (`.codex-deck/worktrees`) are unaffected.
 */
export interface CodexManagedWorktree {
  root: string;
  cwd: string;
  sourceRoot: string;
  sourceCwd: string;
  headSha: string;
  branch: string | null;
}

export interface CodexWorktreeEntry extends CodexManagedWorktree {
  ownerThreadId: string | null;
  owner: {
    status: "none" | "unavailable" | "archived" | "resumable";
    title: string | null;
    updatedAt: number | null;
  };
  isCurrent: boolean;
}

export interface CodexWorktreeList {
  root: string;
  sourceCwd: string;
  entries: CodexWorktreeEntry[];
}

export type CodexWorktreeMode = "fork" | "new";

export interface CodexWorktreeStartResult {
  mode: CodexWorktreeMode;
  checkout: CodexManagedWorktree;
  thread: CodexThreadSummary;
  previousThreadId: string;
  warning: string | null;
}

const OWNER_FILENAME = "codex-thread.json";

async function resolveGitPath(checkout: string, arg: string): Promise<string> {
  return realpath(
    resolve(checkout, await gitText(checkout, ["rev-parse", arg])),
  );
}

function hasManagedLayout(root: string, checkout: string): boolean {
  const rel = relative(root, checkout);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return false;
  const parts = rel.split(sep);
  return parts.length === 2 && /^[0-9a-f]{4}$/i.test(parts[0]) && !!parts[1];
}

async function isSafeCwd(root: string, cwd: string): Promise<boolean> {
  try {
    const [resolvedRoot, resolvedCwd] = await Promise.all([
      realpath(root),
      realpath(cwd),
    ]);
    return (
      (await stat(resolvedCwd)).isDirectory() &&
      isPathWithinDirectory(resolvedCwd, resolvedRoot)
    );
  } catch {
    return false;
  }
}

async function removeEmptyBucket(checkout: string) {
  await rmdir(dirname(checkout)).catch(() => undefined);
}

/** Resolves `desktop.git-worktree-root` (absolute) or `<codex home>/worktrees`. */
export function resolveWorktreeRoot(
  codexHome: string,
  desktop: Record<string, unknown> | null | undefined,
): string {
  const configured = desktop?.["git-worktree-root"];
  if (configured == null) return join(codexHome, "worktrees");
  if (typeof configured !== "string")
    throw new Error("desktop.git-worktree-root must be a string");
  const trimmed = configured.trim();
  if (!trimmed) return join(codexHome, "worktrees");
  if (!isAbsolute(trimmed))
    throw new Error("desktop.git-worktree-root must be an absolute path");
  return resolve(trimmed);
}

export class WorktreeManager {
  public constructor(
    public readonly root: string,
    private readonly ownerFilename = OWNER_FILENAME,
  ) {}

  public async create(
    sourceCwdInput: string,
    options?: Extract<SessionCheckout, { mode: "worktree" }>,
  ): Promise<CodexManagedWorktree> {
    if (!isAbsolute(this.root))
      throw new Error("managed worktree root must be an absolute path");
    const sourceCwd = await realpath(sourceCwdInput).catch(() => {
      throw new CodexWorkspaceError(`cannot resolve ${sourceCwdInput}`);
    });
    const sourceRoot = await repositoryRoot(sourceCwd);
    const relativeCwd = relative(sourceRoot, sourceCwd);
    if (!isPathWithinDirectory(sourceCwd, sourceRoot))
      throw new Error("working directory is outside the repository root");
    // CLI /worktree always starts at HEAD. The new-session canvas can also
    // choose a branch. Never interpret arbitrary revision expressions here.
    const base = options?.ref ?? "HEAD";
    if (options) {
      const state = await readSessionBranches(sourceRoot);
      if (!state?.head)
        throw new CodexWorkspaceError(
          "Cannot create a worktree from a repository without commits.",
        );
      if (base !== "HEAD" && !state.branches.includes(base))
        throw new CodexWorkspaceError(
          "The selected branch is no longer available. Refresh the branches and try again.",
          409,
        );
      if (options.includeChanges && base !== (state.currentRef ?? "HEAD"))
        throw new CodexWorkspaceError(
          "Local changes can only be included from the current branch.",
          409,
        );
    }
    let headSha: string;
    try {
      headSha = await gitText(sourceRoot, [
        "rev-parse",
        "--verify",
        "--end-of-options",
        `${base}^{commit}`,
      ]);
    } catch {
      throw new CodexWorkspaceError(
        "Cannot create a worktree from a repository without commits.",
      );
    }
    await mkdir(this.root, { recursive: true });
    if (process.platform === "darwin")
      await writeFile(join(this.root, ".metadata_never_index"), "");
    let root: string | null = null;
    for (let attempt = 0; attempt < 1024 && !root; attempt++) {
      const bucket = join(
        this.root,
        randomUUID().replaceAll("-", "").slice(0, 4),
      );
      try {
        await mkdir(bucket);
        root = join(bucket, basename(sourceRoot));
      } catch (error) {
        if ((error as { code?: string }).code !== "EEXIST") throw error;
      }
    }
    if (!root) throw new Error("all managed worktree identifiers are in use");
    try {
      await workingTreeGit(sourceRoot, [
        "worktree",
        "add",
        "--detach",
        "--no-checkout",
        root,
        headSha,
      ]);
    } catch (error) {
      await removeEmptyBucket(root);
      throw new Error(
        `cannot create managed worktree: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    try {
      // Write only the destination's config without enabling worktreeConfig
      // for the source repository, then materialize the selected commit.
      const config = await gitText(root, [
        "rev-parse",
        "--path-format=absolute",
        "--git-path",
        "config.worktree",
      ]);
      await runGit(root, ["config", "--file", config, "core.worktree", root]);
      await workingTreeGit(root, [
        "--work-tree=.",
        "reset",
        "--hard",
        "--no-recurse-submodules",
        headSha,
      ]);
      if (options?.includeChanges) {
        await copyWorkingChanges(sourceRoot, root, headSha);
        if ((await gitText(sourceRoot, ["rev-parse", "HEAD"])) !== headSha)
          throw new CodexWorkspaceError(
            "The project branch changed while copying local edits. Please try again.",
            409,
          );
      }
    } catch (error) {
      await this.forceRemove(sourceRoot, root);
      if (error instanceof CodexWorkspaceError) throw error;
      throw new Error(
        `cannot populate managed worktree: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const cwd = join(root, relativeCwd);
    if (!(await isSafeCwd(root, cwd))) {
      await this.forceRemove(sourceRoot, root);
      throw new CodexWorkspaceError(
        `requested base does not contain a safe working directory ${relativeCwd}`,
      );
    }
    clearGitWorktreeParentCache();
    return { root, cwd, sourceRoot, sourceCwd, headSha, branch: null };
  }

  private async forceRemove(sourceRoot: string, root: string) {
    await runGit(sourceRoot, ["worktree", "remove", "--force", root]).catch(
      () => undefined,
    );
    await removeEmptyBucket(root);
  }

  public async list(sourceCwdInput: string): Promise<CodexManagedWorktree[]> {
    const sourceCwd = await realpath(sourceCwdInput).catch(() => {
      throw new CodexWorkspaceError(`cannot resolve ${sourceCwdInput}`);
    });
    const sourceRoot = await repositoryRoot(sourceCwd);
    const relativeCwd = relative(sourceRoot, sourceCwd);
    const managedRoot = await realpath(this.root).catch(() => this.root);
    const commonDir = await resolveGitPath(sourceRoot, "--git-common-dir");
    const output = await runGit(sourceCwd, [
      "worktree",
      "list",
      "--porcelain",
      "-z",
    ]);
    const fields = output.toString("utf8").split("\0");
    const worktrees: CodexManagedWorktree[] = [];
    let current: string[] = [];
    const flush = async () => {
      const entry = current;
      current = [];
      const root = entry
        .find((field) => field.startsWith("worktree "))
        ?.slice("worktree ".length);
      if (!root) return;
      const head = entry.find((field) => field.startsWith("HEAD "))?.slice(5);
      const branch = entry
        .find((field) => field.startsWith("branch "))
        ?.slice(7)
        .replace(/^refs\/heads\//, "");
      try {
        const rootStat = await lstat(root);
        const bucketStat = await lstat(dirname(root));
        if (!rootStat.isDirectory() || !bucketStat.isDirectory()) return;
        const canonical = await realpath(root);
        if (!hasManagedLayout(managedRoot, canonical)) return;
        if (!(await lstat(join(canonical, ".git"))).isFile()) return;
        const gitDir = await resolveGitPath(canonical, "--git-dir");
        const linkedCommon = await resolveGitPath(
          canonical,
          "--git-common-dir",
        );
        if (gitDir === linkedCommon || linkedCommon !== commonDir) return;
        // A different checkout can occupy a stale registration's path.
        const backlink = (
          await readFile(join(gitDir, "gitdir"), "utf8")
        ).trim();
        if (
          (await realpath(resolve(gitDir, backlink))) !==
          (await realpath(join(canonical, ".git")))
        )
          return;
        const cwd = join(canonical, relativeCwd);
        if (!(await isSafeCwd(canonical, cwd)) || !head) return;
        worktrees.push({
          root: canonical,
          cwd,
          sourceRoot,
          sourceCwd,
          headSha: head,
          branch: branch ?? null,
        });
      } catch {
        // Skip registrations that no longer match the managed layout.
      }
    };
    for (const field of fields) {
      if (field === "") await flush();
      else current.push(field);
    }
    await flush();
    return worktrees.sort((a, b) => a.root.localeCompare(b.root));
  }

  private async managedCheckout(checkout: string): Promise<string> {
    const managedRoot = await realpath(this.root);
    const resolved = await realpath(checkout);
    if (!hasManagedLayout(managedRoot, resolved))
      throw new Error(`${checkout} is not a managed worktree`);
    return resolved;
  }

  private async ownerPath(checkout: string): Promise<string> {
    return resolve(
      checkout,
      await gitText(checkout, ["rev-parse", "--git-path", this.ownerFilename]),
    );
  }

  public async owner(checkout: string): Promise<string | null> {
    const path = await this.ownerPath(await this.managedCheckout(checkout));
    let contents: string;
    try {
      contents = await readFile(path, "utf8");
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") return null;
      throw error;
    }
    const record = JSON.parse(contents) as {
      version?: unknown;
      ownerThreadId?: unknown;
    };
    if (
      record.version !== 1 ||
      typeof record.ownerThreadId !== "string" ||
      !record.ownerThreadId
    )
      throw new Error(`invalid worktree owner at ${path}`);
    return record.ownerThreadId;
  }

  /** Publishes the owner record without replacing another owner. */
  public async bindThread(checkout: string, threadId: string): Promise<void> {
    if (!threadId) throw new Error("worktree owner thread ID cannot be empty");
    const existing = await this.owner(checkout);
    if (existing === threadId) return;
    if (existing)
      throw new Error(`worktree already belongs to thread ${existing}`);
    const path = await this.ownerPath(await this.managedCheckout(checkout));
    try {
      await writeFile(
        path,
        JSON.stringify({ version: 1, ownerThreadId: threadId }),
        { flag: "wx" },
      );
    } catch (error) {
      if ((error as { code?: string }).code !== "EEXIST") throw error;
      if ((await this.owner(checkout)) !== threadId)
        throw new Error("worktree was concurrently assigned to another thread");
    }
  }

  /** First-message plugins can replace the empty thread to set base instructions.
   * Only move that exact owner, publishing the new record atomically. */
  public async replaceOwner(checkout: string, previous: string, next: string) {
    if (!previous || !next)
      throw new Error("A worktree owner thread ID is required.");
    const path = await this.ownerPath(await this.managedCheckout(checkout));
    const lock = `${path}.lock`;
    await writeFile(lock, JSON.stringify({ version: 1, ownerThreadId: next }), {
      flag: "wx",
    });
    try {
      const replaced = await renameReplacing(
        lock,
        path,
        async () => (await this.owner(checkout)) === previous,
      );
      if (!replaced)
        throw new CodexWorkspaceError(
          "The worktree owner changed before the first message.",
          409,
        );
    } catch (error) {
      await unlink(lock).catch(() => undefined);
      throw error;
    }
  }

  /** Removes a registered checkout, refusing ignored local files. */
  public async remove(sourceCwd: string, root: string): Promise<void> {
    const checkout = (await this.list(sourceCwd)).find(
      (entry) => isAbsolute(root) && pathKey(entry.root) === pathKey(root),
    );
    if (!checkout)
      throw new CodexWorkspaceError(
        `${root} is not a managed worktree in this repository`,
      );
    if (isPathWithinDirectory(await realpath(sourceCwd), checkout.root))
      throw new CodexWorkspaceError(
        "switch to another checkout before deleting the current worktree",
      );
    const ignored = await workingTreeGit(checkout.root, [
      "ls-files",
      "--others",
      "--ignored",
      "--exclude-standard",
      "-z",
    ]);
    if (ignored.length)
      throw new CodexWorkspaceError(
        "worktree contains ignored local files; remove them before deleting it",
      );
    await workingTreeGit(checkout.sourceRoot, [
      "worktree",
      "remove",
      checkout.root,
    ]);
    await removeEmptyBucket(checkout.root);
    clearGitWorktreeParentCache();
  }
}

export interface WorktreeBinding {
  manager: WorktreeManager;
  checkout: CodexManagedWorktree;
}

export interface WorktreeFlowDeps {
  codexHome: () => string;
  readDesktopConfig: () => Promise<Record<string, unknown> | null>;
  readProjects?: (cwd: string) => Promise<Record<string, unknown> | null>;
  listAgents?: (threadId: string) => Promise<CodexThreadSummary[]>;
  getThreadSummary: (threadId: string) => Promise<CodexThreadSummary>;
  readOwner?: (
    threadId: string,
  ) => Promise<(CodexThreadSummary & { archived: boolean }) | null>;
  isEmptyThread?: (threadId: string) => boolean;
  onNewOwner?: (threadId: string, binding: WorktreeBinding) => void;
  forkThread: (
    threadId: string,
    options?: { cwd?: string },
  ) => Promise<CodexThreadSummary>;
  createThread: (
    cwd: string,
    settings?: Pick<CreateCodexThreadRequest, "model" | "effort"> & {
      approvalPolicy?: "untrusted" | "on-failure" | "on-request" | "never";
      sandbox?: "read-only" | "workspace-write" | "danger-full-access";
      baseInstructions?: string;
      developerInstructions?: string;
    },
  ) => Promise<CodexThreadSummary>;
  archiveThread?: (threadId: string) => Promise<void>;
  hasBackgroundTerminals?: (threadId: string) => Promise<boolean>;
  hasQueuedInput?: (threadId: string) => Promise<boolean>;
  notify: () => void;
}

export const WORKTREE_BUSY_MESSAGE =
  "Creating a worktree requires an idle primary session without queued input.";

export function retainedWorktreeError(
  checkout: CodexManagedWorktree,
  reason: string,
): Error {
  return new Error(
    `${reason} A checkout was retained at ${checkout.root}; remove it with \`git worktree remove <checkout-path>\` from the source repository if it is no longer needed.`,
  );
}

// Different homes and tabs can share a single working directory. Keep branch
// validation, switching and thread/start together for that directory.
const switchingBranches = new Set<string>();

export async function withLocalBranchSwitchLock<T>(
  cwd: string,
  work: () => Promise<T>,
): Promise<T> {
  const root = pathKey(await repositoryRoot(cwd));
  if (switchingBranches.has(root))
    throw new CodexWorkspaceError(
      "Another session is switching this project's branch. Refresh and try again.",
      409,
    );
  switchingBranches.add(root);
  try {
    return await work();
  } finally {
    switchingBranches.delete(root);
  }
}

/** Upstream `/worktree` flows with a per-source-thread creation lock. */
export class WorktreeService {
  private creating = new Set<string>();

  public constructor(private readonly deps: WorktreeFlowDeps) {}

  private async manager(): Promise<WorktreeManager> {
    return new WorktreeManager(
      resolveWorktreeRoot(
        this.deps.codexHome(),
        await this.deps.readDesktopConfig(),
      ),
    );
  }

  /** Codex checks the exact project first, then the main Git checkout.
   * A linked worktree must not bypass explicit distrust of the project. */
  private async checkProjectTrust(cwd: string) {
    const projects = await this.deps.readProjects?.(cwd);
    if (!projects || !Object.keys(projects).length) return;
    const registered = await runGit(cwd, [
      "worktree",
      "list",
      "--porcelain",
      "-z",
    ]);
    const main = registered
      .toString("utf8")
      .split("\0", 1)[0]
      .replace(/^worktree /, "");
    const entries = Object.entries(projects).filter(([path]) =>
      isAbsolute(path),
    );
    for (const path of [resolve(cwd), await realpath(cwd), main]) {
      if (!path) continue;
      const key = pathKey(path);
      const matches = entries.filter(
        ([candidate]) => pathKey(candidate) === key,
      );
      if (!matches.length) continue;
      if (
        matches.some(
          ([, project]) =>
            (project as { trust_level?: unknown } | null)?.trust_level ===
            "untrusted",
        )
      )
        throw new CodexWorkspaceError(
          "Cannot create a worktree from an explicitly untrusted source.",
        );
      return;
    }
  }

  private async sourceCwd(threadId: string, fallback?: string | null) {
    const summary = await this.deps.getThreadSummary(threadId);
    const cwd = summary.cwd || fallback?.trim() || "";
    if (!cwd)
      throw new CodexWorkspaceError(
        "Managed worktrees require a local Git repository.",
      );
    return { summary, cwd };
  }

  private async browseCwd(threadId: string | null, fallback?: string | null) {
    if (threadId) return (await this.sourceCwd(threadId, fallback)).cwd;
    if (!fallback?.trim())
      throw new CodexWorkspaceError("Choose a project directory.");
    return fallback.trim();
  }

  public async list(
    threadId: string | null,
    fallbackCwd?: string | null,
  ): Promise<CodexWorktreeList> {
    const cwd = await this.browseCwd(threadId, fallbackCwd);
    const manager = await this.manager();
    const checkouts = await manager.list(cwd);
    const resolvedCwd = await realpath(cwd).catch(() => cwd);
    const entries = await Promise.all(
      checkouts.map(async (checkout): Promise<CodexWorktreeEntry> => {
        const ownerThreadId = await manager
          .owner(checkout.root)
          .catch(() => null);
        let owner: CodexWorktreeEntry["owner"] = {
          status: ownerThreadId ? "unavailable" : "none",
          title: null,
          updatedAt: null,
        };
        if (ownerThreadId) {
          const thread = await (
            this.deps.readOwner ?? this.deps.getThreadSummary
          )(ownerThreadId).catch(() => null);
          if (thread) {
            const title =
              thread.name?.trim() ||
              thread.preview.split("\n")[0]?.trim() ||
              "Untitled conversation";
            owner = {
              status:
                "archived" in thread && thread.archived
                  ? "archived"
                  : "resumable",
              title:
                [...title].length > 80
                  ? `${[...title].slice(0, 79).join("")}…`
                  : title,
              updatedAt: thread.updatedAt,
            };
          }
        }
        return {
          ...checkout,
          ownerThreadId,
          owner,
          isCurrent: isPathWithinDirectory(
            resolvedCwd,
            await realpath(checkout.root).catch(() => checkout.root),
          ),
        };
      }),
    );
    return { root: manager.root, sourceCwd: cwd, entries };
  }

  private async createManagedSession(
    cwd: string,
    start: (checkout: CodexManagedWorktree) => Promise<CodexThreadSummary>,
    options?: Extract<SessionCheckout, { mode: "worktree" }>,
    forkSource?: string,
  ) {
    await this.checkProjectTrust(cwd);
    const manager = await this.manager();
    const checkout = await manager.create(cwd, options);
    this.deps.notify();
    let thread: CodexThreadSummary;
    try {
      await this.checkProjectTrust(cwd);
      thread = await start(checkout);
    } catch (error) {
      throw retainedWorktreeError(
        checkout,
        `Could not start a session in the managed worktree: ${error instanceof Error ? error.message : String(error)}.`,
      );
    }
    try {
      if (
        thread.threadId === forkSource ||
        (thread.cwd && pathKey(thread.cwd) !== pathKey(checkout.cwd))
      )
        throw new Error("Requested directory or permissions not applied.");
      await manager.bindThread(checkout.root, thread.threadId);
      if (!forkSource)
        this.deps.onNewOwner?.(thread.threadId, { manager, checkout });
    } catch (error) {
      // A malformed fork response must never archive the source thread.
      if (forkSource && thread.threadId !== forkSource)
        await this.deps.archiveThread?.(thread.threadId).catch(() => undefined);
      throw retainedWorktreeError(
        checkout,
        `Cannot register managed worktree ownership: ${error instanceof Error ? error.message : String(error)}.`,
      );
    }
    this.deps.notify();
    return { checkout, thread: { ...thread, cwd: thread.cwd || checkout.cwd } };
  }

  /** First send from a blank canvas has no source thread to fork or resume. */
  public async createSession({
    cwd,
    checkout,
    model,
    effort,
    approvalPolicy,
    sandbox,
    baseInstructions,
    developerInstructions,
  }: CreateCodexThreadRequest & {
    checkout: SessionCheckout;
    approvalPolicy?: "untrusted" | "on-failure" | "on-request" | "never";
    sandbox?: "read-only" | "workspace-write" | "danger-full-access";
    baseInstructions?: string;
    developerInstructions?: string;
  }): Promise<CreateCodexThreadResponse> {
    const start = (dir: string) =>
      this.deps.createThread(dir, {
        model,
        effort,
        ...(approvalPolicy ? { approvalPolicy } : {}),
        ...(sandbox ? { sandbox } : {}),
        ...(baseInstructions ? { baseInstructions } : {}),
        ...(developerInstructions ? { developerInstructions } : {}),
      });
    if (checkout.mode === "local") {
      return withLocalBranchSwitchLock(cwd, async () => {
        await switchLocalBranch(cwd, checkout);
        this.deps.notify();
        const thread = await start(cwd);
        return { threadId: thread.threadId, cwd: thread.cwd || cwd };
      });
    }
    const result = await this.createManagedSession(
      cwd,
      (tree) => start(tree.cwd),
      checkout,
    );
    return { threadId: result.thread.threadId, cwd: result.checkout.cwd };
  }

  private async checkIdle(summary: CodexThreadSummary) {
    if (
      summary.status === "active" ||
      summary.attachedToThreadId ||
      summary.canAcceptDirectInput === false ||
      (await this.deps.hasQueuedInput?.(summary.threadId))
    )
      throw new CodexWorkspaceError(WORKTREE_BUSY_MESSAGE, 409);
    const agents = (await this.deps.listAgents?.(summary.threadId)) ?? [];
    if (agents.some((agent) => agent.status === "active"))
      throw new CodexWorkspaceError(
        "Cannot change: another agent is running.",
        409,
      );
    for (const thread of [summary, ...agents]) {
      if (thread !== summary && thread.status === "notLoaded") continue;
      if (await this.deps.hasBackgroundTerminals?.(thread.threadId))
        throw new CodexWorkspaceError(
          "Stop background terminals before creating a worktree.",
          409,
        );
    }
  }

  public async start(
    threadId: string,
    mode: CodexWorktreeMode,
    fallbackCwd?: string | null,
  ): Promise<CodexWorktreeStartResult> {
    if (this.creating.has(threadId))
      throw new CodexWorkspaceError(
        "A worktree is already being created.",
        409,
      );
    this.creating.add(threadId);
    try {
      const { summary, cwd } = await this.sourceCwd(threadId, fallbackCwd);
      await this.checkIdle(summary);
      // Codex cannot fork an empty conversation before its first rollout.
      if (mode === "fork" && this.deps.isEmptyThread?.(threadId)) mode = "new";
      const result = await this.createManagedSession(
        cwd,
        async (checkout) => {
          const after = await this.deps.getThreadSummary(threadId);
          if (after.cwd !== summary.cwd)
            throw new Error(
              "The source session changed while creating the worktree.",
            );
          await this.checkIdle(after);
          return mode === "fork"
            ? this.deps.forkThread(threadId, { cwd: checkout.cwd })
            : this.deps.createThread(checkout.cwd);
        },
        undefined,
        mode === "fork" ? threadId : undefined,
      );
      return { mode, ...result, previousThreadId: threadId, warning: null };
    } finally {
      this.creating.delete(threadId);
    }
  }

  public async remove(
    threadId: string | null,
    root: string,
    fallbackCwd?: string | null,
  ): Promise<{ message: string }> {
    const cwd = await this.browseCwd(threadId, fallbackCwd);
    const manager = await this.manager();
    try {
      await manager.remove(cwd, root);
    } catch (error) {
      throw new CodexWorkspaceError(
        `Could not remove worktree at ${root}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    this.deps.notify();
    return { message: `Removed worktree at ${root}. Thread history was kept.` };
  }
}
