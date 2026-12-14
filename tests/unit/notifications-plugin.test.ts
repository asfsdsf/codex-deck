import { notificationTarget } from "../../builtin-plugins/notifications/navigation";
import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import test from "node:test";
import { createTestHarness } from "../../api/plugins/testing";
import { createPluginIngest } from "../../api/plugins/ingest";
import {
  defaults,
  NOTIFICATIONS,
} from "../../builtin-plugins/notifications/manifest";
import {
  notificationsServer,
  sendPush,
} from "../../builtin-plugins/notifications/server";

function device(id: string) {
  return {
    endpoint: "https://fcm.googleapis.com/fcm/send/" + id,
    keys: {
      auth: randomBytes(16).toString("base64url"),
      p256dh: createECDH("prime256v1").generateKeys().toString("base64url"),
    },
  };
}

test("push preferences apply per device, suppress resolved requests and expire subscriptions", async (t) => {
  const sent: { device: string; body: string }[] = [];
  const one = device("one");
  const two = device("two");
  const h = await createTestHarness(
    notificationsServer(undefined, async (_ctx, sub, body) => {
      sent.push({ device: sub.endpoint, body });
      return sub.endpoint === two.endpoint ? 410 : 201;
    }),
    { id: NOTIFICATIONS, builtin: true, home: { id: "work" } },
  );
  t.after(() => h.dispose());
  const call = (method: string, params?: unknown) =>
    h.callExposed(NOTIFICATIONS, method, params);
  const ingest = createPluginIngest(h.host);
  const enable = (subscription: ReturnType<typeof device>) =>
    call("enable", {
      subscription,
      preferences: { ...defaults, completed: false },
      machine: "laptop",
    });
  await Promise.all([enable(one), enable(two)]);
  await enable(one);
  const approval = {
    type: "approval_requests_changed" as const,
    threadId: "thread",
    requestId: "r",
  };
  ingest.appServerEvent({ ...approval, pending: true });
  ingest.appServerEvent({ ...approval, pending: false });
  ingest.turnEnded({
    threadId: "thread",
    turnId: "done",
    status: "completed",
    error: null,
  });
  await h.flush();
  assert.equal(sent.length, 2);
  assert.deepEqual(JSON.parse(sent[0].body), {
    category: "approval",
    target: { home: "work", machine: "laptop", session: "thread" },
  });
  assert.equal(await call("status", { endpoint: two.endpoint }), null);
  for (let i = 0; i < 2; i++)
    ingest.turnEnded({
      threadId: "thread",
      turnId: "error",
      status: "failed",
      error: { message: "private details", additionalDetails: null },
    });
  await h.flush();
  assert.equal(sent.length, 3);
  assert.equal(sent[2].device, one.endpoint);
  assert.doesNotMatch(sent[2].body, /private details/);
  await call("disable", { endpoint: one.endpoint });
  ingest.appServerEvent({
    ...approval,
    type: "user_input_requests_changed",
    pending: true,
  });
  await h.flush();
  assert.equal(sent.length, 3);
});

test("browser test delivery uses an encrypted Web Push request and a stable public key", async (t) => {
  let delivered = 0;
  const subscription = device("push-test");
  const h = await createTestHarness(
    notificationsServer(undefined, async (ctx, sub, payload, keys) => {
      return sendPush(
        {
          ...ctx,
          http: {
            async fetch(url, init) {
              assert.equal(url, subscription.endpoint);
              const headers = new Headers(init?.headers);
              assert.equal(headers.get("Content-Encoding"), "aes128gcm");
              assert.ok(headers.has("Authorization"));
              assert.ok(init?.body instanceof Uint8Array);
              assert.ok(!Buffer.from(init.body).includes(payload));
              delivered++;
              return new Response(null, { status: 201 });
            },
          },
        },
        sub,
        payload,
        keys,
      );
    }),
    { id: NOTIFICATIONS, builtin: true },
  );
  t.after(() => h.dispose());
  const call = (method: string, params?: unknown) =>
    h.callExposed(NOTIFICATIONS, method, params);
  const keys = await Promise.all([call("publicKey"), call("publicKey")]);
  assert.equal(keys[0], keys[1]);
  await call("enable", { subscription, preferences: defaults });
  await call("test", { endpoint: subscription.endpoint });
  assert.equal(delivered, 1);
  await assert.rejects(
    call("enable", {
      subscription: { ...subscription, endpoint: "https://example.com/" },
      preferences: defaults,
    }),
    { code: "invalid-input" },
  );
});

test("a notification fragment can target an additional home without colliding with home links", () => {
  const target = {
    home: "Work team",
    machine: "m1",
    workflow: "project/review",
  };
  assert.deepEqual(
    notificationTarget(
      "#deck-notification=" + encodeURIComponent(JSON.stringify(target)),
    ),
    target,
  );
  assert.equal(notificationTarget("#agent:copilot"), null);
  assert.equal(notificationTarget("#deck-notification=%"), null);
});
