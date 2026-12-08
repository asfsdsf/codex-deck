import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Hono } from "hono";
import {
  buildPermissionOptions,
  PermissionManager,
  parsePermissionSettings,
  parseTurnContextPermissions,
  readLastTurnContext,
} from "../../api/codex-permissions";
import { registerWorkspaceRoutes } from "../../api/server/workspace-routes";
import { parsePermissionArgs } from "../../web/permission-args";

const builtins = [
  { id: ":read-only", description: null, allowed: true },
  { id: ":workspace", description: null, allowed: true },
  { id: ":danger-full-access", description: null, allowed: true },
];

function resume(overrides: Record<string, unknown> = {}) {
  return {
    cwd: "/repo",
    approvalPolicy: "on-request",
    approvalsReviewer: "user",
    sandbox: {
      type: "workspaceWrite",
      networkAccess: false,
      writableRoots: [],
    },
    activePermissionProfile: { id: ":workspace", extends: null },
    ...overrides,
  };
}

test("permission options mirror the upstream picker, current markers, and requirement gates", () => {
  const settings = parsePermissionSettings("t", resume());
  const options = buildPermissionOptions(
    settings,
    [...builtins, { id: "locked", description: "Team", allowed: false }],
    {
      allowedApprovalPolicies: ["on-request", "untrusted"],
      allowedApprovalsReviewers: null,
      allowedSandboxModes: null,
      allowedPermissionProfiles: null,
    },
    true,
  );
  assert.deepEqual(
    options.map((option) => option.label),
    [
      "Ask for approval",
      "Approve for me",
      "Full Access",
      "Read Only",
      "locked",
    ],
  );
  assert.equal(options[0].isCurrent, true);
  assert.equal(options[1].isCurrent, false);
  assert.equal(options[2].requiresConfirmation, true);
  assert.equal(options[2].disabledReason, "Disabled by requirements");
  assert.equal(options[4].disabledReason, "Disabled by requirements");
  assert.equal(options[4].description, "Team");
  assert.deepEqual(buildPermissionOptions(settings, [], null, true), []);

  const unknown = buildPermissionOptions(
    parsePermissionSettings(
      "t",
      resume({ activePermissionProfile: { id: "gone", extends: null } }),
    ),
    builtins,
    null,
    false,
  );
  assert.equal(unknown.at(-1)?.disabledReason, "Not available on this server");
  assert.equal(unknown.at(-1)?.isCurrent, true);
  assert.equal(
    unknown.some((option) => option.label === "Approve for me"),
    false,
  );
});

test("permission manager applies selections via thread/settings/update and broadcasts updates", async () => {
  const calls: Array<[string, Record<string, unknown>]> = [];
  let current = resume();
  const notified: string[] = [];
  const manager = new PermissionManager(
    async (method, params) => {
      calls.push([method, params]);
      if (method === "thread/resume") return current;
      if (method === "configRequirements/read") return { requirements: null };
      if (method === "config/read") return { config: { features: {} } };
      if (method === "permissionProfile/list")
        return { data: builtins, nextCursor: null };
      if (method === "thread/settings/update") {
        current = resume({
          approvalPolicy: params.approvalPolicy,
          approvalsReviewer: params.approvalsReviewer,
          activePermissionProfile: { id: params.permissions, extends: null },
        });
        return {};
      }
      throw new Error(`unexpected ${method}`);
    },
    (id) => notified.push(id),
  );
  const snapshot = await manager.apply("t", { profileId: ":approve-for-me" });
  const update = calls.find(([method]) => method === "thread/settings/update");
  assert.deepEqual(update?.[1], {
    threadId: "t",
    permissions: ":workspace",
    approvalPolicy: "on-request",
    approvalsReviewer: "auto_review",
  });
  assert.equal(
    snapshot.options.find((option) => option.isCurrent)?.label,
    "Approve for me",
  );
  assert.deepEqual(notified, ["t"]);
  await assert.rejects(
    manager.apply("t", { profileId: "missing" }),
    /Unknown permission profile/,
  );

  manager.handleNotification("thread/settings/updated", {
    threadId: "t",
    threadSettings: { ...current, approvalPolicy: "never" },
  });
  assert.deepEqual(notified, ["t", "t"]);
});

test("permission discovery reports unsupported servers with upstream wording", async () => {
  const manager = new PermissionManager(
    async (method) => {
      if (method === "thread/resume") return resume();
      const error = Object.assign(new Error("Method not found"), {
        code: -32601,
      });
      throw error;
    },
    () => {},
  );
  await assert.rejects(
    manager.read("t"),
    /does not support permission discovery/,
  );
});

test("/permissions inline args and route validation", async () => {
  assert.deepEqual(
    parsePermissionArgs(":workspace --approval-policy=never --reviewer user"),
    {
      profileId: ":workspace",
      approvalPolicy: "never",
      approvalsReviewer: "user",
    },
  );
  assert.throws(() => parsePermissionArgs(""), /Usage: \/permissions/);
  assert.throws(() => parsePermissionArgs("a b"), /Unexpected/);
  assert.throws(
    () => parsePermissionArgs("a --reviewer=robot"),
    /Unknown permission reviewer/,
  );

  const app = new Hono();
  const applied: unknown[] = [];
  registerWorkspaceRoutes(app, {
    getClient: () => ({
      applyPermissions: async (id, selection) => {
        applied.push([id, selection]);
        return {} as never;
      },
    }),
  });
  const post = (body: unknown) =>
    app.request("/api/codex/threads/t/permissions", {
      method: "POST",
      body: JSON.stringify(body),
    });
  assert.equal((await post({})).status, 400);
  assert.equal(
    (await post({ profileId: ":workspace", approvalPolicy: "sometimes" }))
      .status,
    400,
  );
  assert.equal(
    (await post({ profileId: ":workspace", approvalsReviewer: "auto_review" }))
      .status,
    200,
  );
  assert.deepEqual(applied, [
    [
      "t",
      {
        profileId: ":workspace",
        approvalPolicy: null,
        approvalsReviewer: "auto_review",
      },
    ],
  ]);
});

function turnContext(payload: Record<string, unknown>): string {
  return JSON.stringify({ type: "turn_context", payload });
}

test("a rollout's last turn context gives the thread's saved permissions", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codex-deck-permissions-"));
  try {
    const path = join(dir, "rollout.jsonl");
    const filler = JSON.stringify({
      type: "response_item",
      payload: { text: "x".repeat(300 * 1024) },
    });
    await writeFile(
      path,
      [
        turnContext({ approval_policy: "on-request" }),
        filler,
        turnContext({
          cwd: "/repo",
          approval_policy: "never",
          approvals_reviewer: "user",
          sandbox_policy: { type: "danger-full-access" },
        }),
        filler,
        filler,
        "",
      ].join("\n"),
    );
    const payload = await readLastTurnContext(path);
    const settings = parseTurnContextPermissions("t", payload);
    assert.deepEqual(settings, {
      threadId: "t",
      cwd: "/repo",
      approvalPolicy: "never",
      approvalsReviewer: "user",
      sandboxPolicy: { type: "dangerFullAccess" },
      activePermissionProfile: null,
    });
    assert.equal(
      buildPermissionOptions(settings!, builtins, null, false).find(
        (option) => option.isCurrent,
      )?.label,
      "Full Access",
    );
    assert.equal(await readLastTurnContext(path, 64 * 1024), null);

    const empty = join(dir, "empty.jsonl");
    await writeFile(empty, "");
    assert.equal(await readLastTurnContext(empty), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  assert.deepEqual(
    parseTurnContextPermissions("t", {
      approval_policy: "on-request",
      sandbox_policy: {
        type: "workspace-write",
        network_access: true,
        writable_roots: ["/tmp"],
      },
    })?.sandboxPolicy,
    { type: "workspaceWrite", networkAccess: true, writableRoots: ["/tmp"] },
  );
  assert.equal(parseTurnContextPermissions("t", { model: "m" }), null);
});

test("reads without resume never load a thread the app server does not have", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codex-deck-permissions-"));
  try {
    const path = join(dir, "rollout.jsonl");
    await writeFile(
      path,
      turnContext({
        approval_policy: "on-request",
        sandbox_policy: { type: "read-only" },
      }) + "\n",
    );
    const methods: string[] = [];
    const notified: string[] = [];
    let loaded = false;
    const manager = new PermissionManager(
      async (method) => {
        methods.push(method);
        if (method === "thread/resume") return resume();
        if (method === "configRequirements/read") return { requirements: null };
        if (method === "config/read") return { config: { features: {} } };
        if (method === "permissionProfile/list")
          return { data: builtins, nextCursor: null };
        throw new Error(`unexpected ${method}`);
      },
      (id) => notified.push(id),
      async () => ({ loaded, path }),
    );
    const current = async (threadId: string) =>
      (await manager.read(threadId, { resume: false })).options.find(
        (option) => option.isCurrent,
      )?.label;

    assert.equal(await current("cold"), "Read Only");
    assert.equal(methods.includes("thread/resume"), false);

    // A loaded thread resumes cheaply for its live settings.
    loaded = true;
    assert.equal(await current("live"), "Ask for approval");
    assert.equal(methods.includes("thread/resume"), true);

    // Settings a start, resume or fork response carries are used as they are.
    methods.length = 0;
    loaded = false;
    manager.observe(
      "started",
      resume({
        approvalPolicy: "never",
        sandbox: { type: "dangerFullAccess" },
        activePermissionProfile: { id: ":danger-full-access", extends: null },
      }),
    );
    assert.deepEqual(notified, ["started"]);
    assert.equal(await current("started"), "Full Access");
    assert.equal(methods.includes("thread/resume"), false);
    manager.observe("ignored", { thread: { id: "ignored" } });
    assert.deepEqual(notified, ["started"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the permissions route reads without resume on request", async () => {
  const reads: unknown[] = [];
  const app = new Hono();
  registerWorkspaceRoutes(app, {
    getClient: () => ({
      readPermissions: async (id, options) => {
        reads.push([id, options]);
        return {} as never;
      },
    }),
  });
  await app.request("/api/codex/threads/t/permissions?resume=0");
  await app.request("/api/codex/threads/t/permissions");
  assert.deepEqual(reads, [
    ["t", { resume: false }],
    ["t", { resume: true }],
  ]);
});

test("a thread with no rollout yet takes a permission change", async () => {
  const updates: Record<string, unknown>[] = [];
  const manager = new PermissionManager(
    async (method, params) => {
      if (method === "thread/resume")
        throw new Error("no rollout found for thread id fresh");
      if (method === "configRequirements/read") return { requirements: null };
      if (method === "config/read") return { config: { features: {} } };
      if (method === "permissionProfile/list")
        return { data: builtins, nextCursor: null };
      if (method === "thread/settings/update") {
        updates.push(params);
        manager.handleNotification("thread/settings/updated", {
          threadId: "fresh",
          threadSettings: resume({
            approvalPolicy: "never",
            sandbox: { type: "dangerFullAccess" },
            activePermissionProfile: {
              id: ":danger-full-access",
              extends: null,
            },
          }),
        });
        return {};
      }
      throw new Error(`unexpected ${method}`);
    },
    () => {},
  );
  // Without settings from its start there is nothing to fall back on.
  await assert.rejects(manager.read("fresh"), /no rollout found/);
  manager.observe(
    "fresh",
    resume({
      sandbox: { type: "readOnly" },
      activePermissionProfile: { id: ":read-only", extends: null },
    }),
  );
  assert.equal(
    (await manager.read("fresh")).options.find((option) => option.isCurrent)
      ?.label,
    "Read Only",
  );
  const snapshot = await manager.apply("fresh", {
    profileId: ":danger-full-access",
  });
  assert.equal(updates.length, 1);
  assert.equal(
    snapshot.options.find((option) => option.isCurrent)?.label,
    "Full Access",
  );
});
