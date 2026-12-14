import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import test from "node:test";
import { createTestHarness } from "../../api/plugins/testing";
import {
  defaults,
  NOTIFICATIONS,
} from "../../builtin-plugins/notifications/manifest";
import { notificationsServer } from "../../builtin-plugins/notifications/server";
import { workflowNotificationsServer } from "../../builtin-plugins/workflow-notifications/server";

test("workflow outcomes reach opted-in devices through Notifications, from the opt-in on", async (t) => {
  const sent: unknown[] = [];
  const statuses: Record<string, string> = {
    "project/a": "running",
    "project/b": "running",
  };
  const h = await createTestHarness(workflowNotificationsServer(), {
    id: "codex-deck.workflow-notifications",
    builtin: true,
    home: { id: "work" },
    plugins: [
      {
        id: NOTIFICATIONS,
        definition: notificationsServer(undefined, async (_ctx, _sub, body) => {
          sent.push(JSON.parse(body));
          return 201;
        }),
      },
    ],
    services: {
      workflow: {
        list: async () =>
          Object.entries(statuses).map(([key, status]) => ({ key, status })),
      },
    },
  });
  t.after(() => h.dispose());
  const changed = async (key: string, status: string) => {
    statuses[key] = status;
    h.publish("workflow/changed", { workflowKey: key });
    await h.flush();
  };

  // No device has opted in: nothing is read or sent.
  await changed("project/a", "completed");
  assert.deepEqual(sent, []);

  // Opting in takes the current states as the baseline: project/a finished
  // before, so it is not reported now.
  await h.callExposed(NOTIFICATIONS, "enable", {
    subscription: {
      endpoint: "https://fcm.googleapis.com/fcm/send/device",
      keys: {
        auth: randomBytes(16).toString("base64url"),
        p256dh: createECDH("prime256v1").generateKeys().toString("base64url"),
      },
    },
    preferences: defaults,
    machine: null,
  });
  await h.flush();
  assert.deepEqual(sent, []);

  await changed("project/b", "failed");
  assert.deepEqual(sent, [
    {
      category: "failed",
      target: { home: "work", machine: null, workflow: "project/b" },
    },
  ]);
  await changed("project/b", "failed");
  assert.equal(sent.length, 1, "an unchanged status is not reported again");
});
