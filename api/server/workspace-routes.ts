import type { Context, Hono } from "hono";
import {
  getCodexAppServerClient,
  type CodexAppServerClientFacade,
} from "../codex-app-server";
import {
  changeThreadWorkingDirectory,
  CodexWorkspaceError,
} from "../codex-working-directory";
import {
  parseApprovalPolicy,
  parseApprovalsReviewer,
} from "../codex-permissions";
import { readSessionBranches } from "../codex-worktree-git";
import {
  normalizeCwdPath,
  responseStatusForError,
  toErrorMessage,
} from "./utils";

type WorkspaceClient = Pick<
  CodexAppServerClientFacade,
  | "getThreadSummary"
  | "listBackgroundTerminals"
  | "forkThread"
  | "archiveThread"
  | "readPermissions"
  | "previewPermissions"
  | "applyPermissions"
  | "readGuardianReviews"
  | "approveGuardianDenial"
  | "listWorktrees"
  | "startWorktree"
  | "removeWorktree"
>;

export function registerWorkspaceRoutes(
  app: Hono,
  deps: {
    subscribe?: () => void;
    getClient?: () => WorkspaceClient;
  } = {},
) {
  const run = async (
    c: Context,
    work: (client: WorkspaceClient) => Promise<unknown>,
  ) => {
    try {
      deps.subscribe?.();
      const result = await work((deps.getClient ?? getCodexAppServerClient)());
      return result instanceof Response ? result : c.json(result);
    } catch (error) {
      return c.json(
        { error: toErrorMessage(error) },
        error instanceof CodexWorkspaceError
          ? error.status
          : responseStatusForError(error),
      );
    }
  };

  app.post("/api/codex/threads/:id/working-directory", (c) =>
    run(c, async (client) => {
      const threadId = c.req.param("id")?.trim();
      const body = await c.req.json().catch(() => null);
      if (
        !threadId ||
        !body ||
        typeof body.path !== "string" ||
        (body.currentCwd != null && typeof body.currentCwd !== "string")
      )
        return c.json(
          { error: "Thread ID and a directory path are required." },
          400,
        );
      if (!client.getThreadSummary || !client.forkThread)
        throw new Error("Changing directories is unavailable on this server.");
      return changeThreadWorkingDirectory(
        {
          getThreadSummary: client.getThreadSummary,
          forkThread: client.forkThread,
          archiveThread: client.archiveThread,
          hasBackgroundTerminals: client.listBackgroundTerminals
            ? async (id) =>
                (await client.listBackgroundTerminals!(id)).length > 0
            : undefined,
        },
        threadId,
        body.path,
        body.currentCwd,
      );
    }),
  );

  app.get("/api/codex/permissions", (c) =>
    run(c, async (client) => {
      if (!client.previewPermissions)
        throw new Error("Permission settings are unavailable on this server.");
      return client.previewPermissions(c.req.query("cwd")?.trim() || null);
    }),
  );

  app.get("/api/codex/threads/:id/permissions", (c) =>
    run(c, async (client) => {
      const threadId = c.req.param("id")?.trim();
      if (!threadId) return c.json({ error: "Thread ID is required." }, 400);
      if (!client.readPermissions)
        throw new Error("Permission settings are unavailable on this server.");
      // `resume=0`: read without loading the thread (the composer toolbar).
      return client.readPermissions(threadId, {
        resume: c.req.query("resume") !== "0",
      });
    }),
  );

  app.post("/api/codex/threads/:id/permissions", (c) =>
    run(c, async (client) => {
      const threadId = c.req.param("id")?.trim();
      const body = await c.req.json().catch(() => null);
      const approvalPolicy =
        body?.approvalPolicy == null
          ? null
          : parseApprovalPolicy(body.approvalPolicy);
      const approvalsReviewer =
        body?.approvalsReviewer == null
          ? null
          : parseApprovalsReviewer(body.approvalsReviewer);
      if (
        !threadId ||
        typeof body?.profileId !== "string" ||
        !body.profileId.trim() ||
        (body.approvalPolicy != null && !approvalPolicy) ||
        (body.approvalsReviewer != null && !approvalsReviewer)
      )
        return c.json(
          {
            error:
              "A permission profile and optional valid approval policy and reviewer are required.",
          },
          400,
        );
      if (!client.applyPermissions)
        throw new Error("Permission settings are unavailable on this server.");
      return client.applyPermissions(threadId, {
        profileId: body.profileId,
        approvalPolicy,
        approvalsReviewer,
      });
    }),
  );

  app.get("/api/codex/threads/:id/auto-review", (c) =>
    run(c, async (client) => {
      const threadId = c.req.param("id")?.trim();
      if (!threadId) return c.json({ error: "Thread ID is required." }, 400);
      if (!client.readGuardianReviews)
        throw new Error("Auto-review activity is unavailable on this server.");
      return client.readGuardianReviews(threadId);
    }),
  );

  app.post("/api/codex/threads/:id/auto-review/:reviewId/approve", (c) =>
    run(c, async (client) => {
      const threadId = c.req.param("id")?.trim();
      const reviewId = c.req.param("reviewId")?.trim();
      if (!threadId || !reviewId)
        return c.json({ error: "Thread and review IDs are required." }, 400);
      if (!client.approveGuardianDenial)
        throw new Error("Auto-review retries are unavailable on this server.");
      return client.approveGuardianDenial(threadId, reviewId);
    }),
  );

  app.get("/api/codex/worktrees/branches", async (c) => {
    try {
      const cwd = normalizeCwdPath(c.req.query("cwd") ?? "");
      if (!cwd) return c.json({ error: "cwd is required" }, 400);
      return c.json({ repository: await readSessionBranches(cwd) });
    } catch (error) {
      return c.json(
        { error: toErrorMessage(error) },
        error instanceof CodexWorkspaceError
          ? error.status
          : responseStatusForError(error),
      );
    }
  });

  const listWorktrees = (c: Context) =>
    run(c, async (client) => {
      const threadId = c.req.param("id")?.trim() || null;
      const cwd = normalizeCwdPath(c.req.query("cwd") ?? "");
      if (!threadId && !cwd) return c.json({ error: "cwd is required" }, 400);
      if (!client.listWorktrees)
        throw new Error("Managed worktrees are unavailable on this server.");
      return client.listWorktrees(threadId, cwd || null);
    });
  app.get("/api/codex/threads/:id/worktrees", listWorktrees);
  app.get("/api/codex/worktrees", listWorktrees);

  app.post("/api/codex/threads/:id/worktrees", (c) =>
    run(c, async (client) => {
      const threadId = c.req.param("id")?.trim();
      const body = await c.req.json().catch(() => null);
      if (
        !threadId ||
        (body?.mode !== "fork" && body?.mode !== "new") ||
        (body.currentCwd != null && typeof body.currentCwd !== "string")
      )
        return c.json(
          { error: "Thread ID and a mode of fork or new are required." },
          400,
        );
      if (!client.startWorktree)
        throw new Error("Managed worktrees are unavailable on this server.");
      return client.startWorktree(threadId, body.mode, body.currentCwd);
    }),
  );

  const removeWorktree = (c: Context) =>
    run(c, async (client) => {
      const threadId = c.req.param("id")?.trim() || null;
      const body = await c.req.json().catch(() => null);
      if (
        (!threadId && !body?.currentCwd) ||
        typeof body?.root !== "string" ||
        !body.root.trim() ||
        (body.currentCwd != null && typeof body.currentCwd !== "string")
      )
        return c.json(
          { error: "A thread or project and a worktree root are required." },
          400,
        );
      if (!client.removeWorktree)
        throw new Error("Managed worktrees are unavailable on this server.");
      return client.removeWorktree(
        threadId,
        body.root,
        normalizeCwdPath(body.currentCwd ?? "") || null,
      );
    });
  app.post("/api/codex/threads/:id/worktrees/remove", removeWorktree);
  app.post("/api/codex/worktrees/remove", removeWorktree);
}
