import { PluginError, type PluginErrorCode } from "../../api/plugins/errors";
import type { PluginDefinition, ServiceObject } from "../../api/plugins/types";
import {
  getCommitPatch,
  getFilePatch,
  getGitGraph,
  getGitStatus,
  GitRouteError,
  registerGitWorkspaceRoutes,
} from "../../api/server/git-workspace-routes";
import {
  optionalCount,
  optionalText,
  requiredText,
  serviceInput,
  sessionCwd,
} from "../panes/service-input";
import type { GitService } from "../panes/service-types";
import { workspaceChanged, type PaneServerDeps } from "../server-context";

export const GIT_SERVICE_METHODS = ["status", "diff", "log"] as const;

const GIT_ERROR_CODES: Record<GitRouteError["status"], PluginErrorCode> = {
  400: "invalid-input",
  404: "not-found",
  409: "conflict",
  500: "internal",
};

async function gitCall<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof GitRouteError)
      throw new PluginError(GIT_ERROR_CODES[error.status], error.message);
    throw error;
  }
}

function gitService(deps: PaneServerDeps): GitService {
  const cwdOf = (threadId: string) =>
    sessionCwd(deps.resolveSessionProjectPath, threadId);
  return {
    status: async (params) => {
      const threadId = requiredText(serviceInput(params), "threadId", 256);
      // Status reports a missing or non-Git project as `unavailableReason`.
      const cwd = await deps.resolveSessionProjectPath(threadId);
      if (cwd === undefined)
        throw new PluginError("not-found", "Session not found.");
      return gitCall(() => getGitStatus(threadId, cwd, "none"));
    },
    diff: async (params) => {
      const input = serviceInput(params);
      const threadId = requiredText(input, "threadId", 256);
      const commit = optionalText(input, "commit", 128);
      const cwd = await cwdOf(threadId);
      if (commit) return gitCall(() => getCommitPatch(threadId, cwd, commit));
      const path = requiredText(input, "path");
      return gitCall(() =>
        getFilePatch(threadId, cwd, path, input.staged === true),
      );
    },
    log: async (params) => {
      const input = serviceInput(params);
      const threadId = requiredText(input, "threadId", 256);
      const cwd = await cwdOf(threadId);
      return gitCall(() =>
        getGitGraph(threadId, cwd, {
          branch: optionalText(input, "branch", 512),
          cursor: optionalText(input, "cursor", 1024),
          count: optionalCount(input, "count"),
        }),
      );
    },
  };
}

/**
 * The Git built-in: the Git pane's routes (mounted at
 * /api/plugins/codex-deck.git/routes) and the read-only `git` service. Git
 * actions publish `workspace/files-changed`.
 */
export function gitServer(deps: PaneServerDeps): PluginDefinition {
  return {
    provides: ["git"],
    apply(ctx) {
      registerGitWorkspaceRoutes(ctx.routes, {
        resolveSessionProjectPath: deps.resolveSessionProjectPath,
        resolveWorkflowProjectPath: deps.resolveWorkflowProjectPath,
        workflowRouteUnavailable: deps.workflowRouteUnavailable,
        onChanged: workspaceChanged(deps),
      });
      ctx.provide("git", gitService(deps) as unknown as ServiceObject, {
        expose: GIT_SERVICE_METHODS,
      });
    },
  };
}
