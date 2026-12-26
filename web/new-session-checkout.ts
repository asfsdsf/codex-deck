import type { SessionBranches, SessionCheckout } from "@codex-deck/api";

export interface NewSessionDraft {
  cwd: string;
  /** A project-specific composer that stays mounted while the target is edited. */
  composerKey: string;
  mode: "local" | "worktree";
  /** null follows the currently checked-out branch, even after a refresh. */
  ref: string | null;
  includeChanges: boolean;
}

export function newSessionDraft(
  cwd: string,
  composerKey = `new-session:${cwd}`,
): NewSessionDraft {
  return { cwd, composerKey, mode: "local", ref: null, includeChanges: true };
}

export function branchName(ref: string) {
  return ref.replace(/^refs\/(heads|remotes)\//, "");
}

export function resolveSessionCheckout(
  draft: NewSessionDraft,
  repo: SessionBranches | null,
): { checkout?: SessionCheckout; error?: string } {
  if (!draft.cwd) return { error: "Choose a project to start a session." };
  if (draft.mode === "local" && !draft.ref) return {};
  if (!repo?.head)
    return { error: "Choose a Git project with at least one commit." };
  const current = repo.currentRef ?? "HEAD";
  const ref = draft.ref ?? current;
  if (ref !== current && !repo.branches.includes(ref))
    return {
      error: "This branch is no longer available. Choose another branch.",
    };
  if (draft.mode === "worktree")
    return {
      checkout: {
        mode: "worktree",
        ref,
        includeChanges:
          ref === current && repo.hasChanges && draft.includeChanges,
      },
    };
  if (ref === current) return {};
  if (!ref.startsWith("refs/heads/"))
    return { error: "Choose a local branch or switch to Worktree." };
  if (repo.hasChanges)
    return {
      error:
        "This folder has local changes. Choose Worktree to keep them in place or save them before switching branches.",
    };
  return { checkout: { mode: "local", ref, expectedRef: repo.currentRef } };
}
