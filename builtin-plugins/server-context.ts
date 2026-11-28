import { randomUUID } from "node:crypto";
import type { Context } from "hono";
import type { CodexAppServerClientFacade } from "../api/codex-app-server";
import { isPluginError, pluginErrorStatus } from "../api/plugins/errors";
import type { PluginEventMap } from "../api/plugins/types";
import { responseStatusForError, toErrorMessage } from "../api/server/utils";
import type { CodexAppServerEvent } from "../api/storage/runtime";

/** Where a workspace route found its project. */
export type WorkspaceScope = "sessions" | "workflow-project";

/**
 * What the pane built-ins (terminal, workflow, git, files, hooks) need from
 * the server. create-server.ts passes the real implementations.
 */
export interface PaneServerDeps {
  /** A session's cwd: null when it has none, undefined when it is unknown. */
  resolveSessionProjectPath(
    sessionId: string,
  ): Promise<string | null | undefined>;
  /** A workflow's project root: null when it has none, undefined when unknown. */
  resolveWorkflowProjectPath(
    workflowKey: string,
  ): Promise<string | null | undefined>;
  /** True when a workflow-scoped request must be refused (remote mode, not relayed). */
  workflowRouteUnavailable(headers: Headers): boolean;
  /** Send a live event to every browser through the shared sessions stream. */
  emitAppServerEvent(event: CodexAppServerEvent): void;
  /** Observe the live events the server sends to browsers. */
  onAppServerEvent(listener: (event: CodexAppServerEvent) => void): () => void;
  /** Publish a catalog event on the plugin bus (plugins only, not browsers). */
  publish<N extends keyof PluginEventMap>(
    name: N,
    payload: PluginEventMap[N],
    options?: { threadId?: string | null },
  ): void;
}

/**
 * After a write to a workspace (a Git action, a saved or uploaded file):
 * browsers refresh through the shared stream and plugins get
 * `workspace/files-changed`.
 */
export function workspaceChanged(deps: PaneServerDeps) {
  return (projectPath: string, key: string, scope: WorkspaceScope) => {
    deps.emitAppServerEvent({
      type: "workspace_files_changed",
      projectPath,
      threadId: key,
      revision: randomUUID(),
    });
    deps.publish(
      "workspace/files-changed",
      { cwd: projectPath },
      { threadId: scope === "sessions" ? key : null },
    );
  };
}

export interface BuiltinCodexRouteOptions {
  /** Subscribe the server to app-server events before a route reads live state. */
  subscribe?: () => void;
  /** The `codex` service of the plugin context (`ctx.use("codex")`). */
  getClient: () => Partial<CodexAppServerClientFacade>;
}

/** HTTP status of a route failure, whether or not it crossed a service. */
export function builtinRouteErrorStatus(error: unknown) {
  return (
    isPluginError(error)
      ? pluginErrorStatus(error)
      : responseStatusForError(error)
  ) as 500;
}

/** Native routes keep validation in their feature module and share error transport. */
export function builtinCodexRouteRunner(deps: BuiltinCodexRouteOptions) {
  return async (
    c: Context,
    work: (client: Partial<CodexAppServerClientFacade>) => Promise<unknown>,
  ) => {
    try {
      deps.subscribe?.();
      const result = await work(deps.getClient());
      return result instanceof Response ? result : c.json(result);
    } catch (error) {
      return c.json(
        { error: toErrorMessage(error) },
        builtinRouteErrorStatus(error),
      );
    }
  };
}
