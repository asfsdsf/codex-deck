import webPush, { type PushSubscription, type VapidKeys } from "web-push";
import { PluginError } from "../../api/plugins/errors";
import type { PluginContext, PluginDefinition } from "../../api/plugins/types";
import {
  requiredText,
  serviceInput,
  optionalText,
} from "../panes/service-input";
import {
  categories,
  NOTIFICATIONS,
  type Category,
  type Preferences,
  type NotificationTarget,
} from "./manifest";

interface Device {
  subscription: PushSubscription;
  preferences: Preferences;
  machine: string | null;
}
type Devices = Device[];
interface Alert {
  category: Category | "test";
  session?: string;
  workflow?: string;
}

const DEVICES = "subscriptions";
const KEYS = "vapid";
const MAX_DEVICES = 64;

/** Only send to browser push services. Never follow a redirect elsewhere. */
function endpoint(input: Record<string, unknown>): string {
  const value = requiredText(input, "endpoint", 4096);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new PluginError("invalid-input", "Invalid push endpoint.");
  }
  const host = url.hostname;
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    !(
      host === "fcm.googleapis.com" ||
      host === "updates.push.services.mozilla.com" ||
      host === "web.push.apple.com" ||
      host.endsWith(".push.apple.com") ||
      host.endsWith(".notify.windows.com") ||
      host === "push.services.mozilla.com"
    )
  ) {
    throw new PluginError(
      "invalid-input",
      "This browser's push service is unsupported.",
    );
  }
  return url.href;
}

function parseDevice(input: unknown): Device {
  const params = serviceInput(input);
  const sub = serviceInput(params.subscription);
  const keys = serviceInput(sub.keys);
  const preferences = serviceInput(params.preferences);
  const auth = requiredText(keys, "auth", 64);
  const p256dh = requiredText(keys, "p256dh", 128);
  if (
    Buffer.from(auth, "base64url").length !== 16 ||
    Buffer.from(p256dh, "base64url").length !== 65 ||
    Object.keys(categories).some((key) => typeof preferences[key] !== "boolean")
  ) {
    throw new PluginError(
      "invalid-input",
      "Invalid browser subscription or event choices.",
    );
  }
  return {
    subscription: { endpoint: endpoint(sub), keys: { auth, p256dh } },
    machine: optionalText(params, "machine", 256) ?? null,
    preferences: {
      approval: preferences.approval === true,
      question: preferences.question === true,
      completed: preferences.completed === true,
      failed: preferences.failed === true,
    },
  };
}

async function signingKeys(ctx: PluginContext): Promise<VapidKeys> {
  const existing = await ctx.storage.get<VapidKeys>(KEYS);
  if (existing) return existing.value;
  return (await ctx.storage.update<VapidKeys>(
    KEYS,
    (keys) => keys ?? webPush.generateVAPIDKeys(),
  ))!.value;
}

export type PushDelivery = (
  ctx: PluginContext,
  subscription: PushSubscription,
  payload: string,
  keys: VapidKeys,
) => Promise<number>;

export const sendPush: PushDelivery = async (
  ctx,
  subscription,
  payload,
  keys,
) => {
  const request = webPush.generateRequestDetails(subscription, payload, {
    TTL: 300,
    urgency: "high",
    vapidDetails: { ...keys, subject: "https://github.com/asfsdsf/codex-deck" },
  });
  const result = await ctx.http.fetch(request.endpoint, {
    method: request.method,
    headers: request.headers,
    body: new Uint8Array(request.body),
    redirect: "error",
    timeoutMs: 10_000,
  });
  await result.body?.cancel();
  return result.status;
};

export function notificationsServer(
  subscribe?: () => void,
  deliver: PushDelivery = sendPush,
): PluginDefinition {
  return {
    inject: { optional: ["workflow"] },
    provides: [NOTIFICATIONS],
    async apply(ctx) {
      const devices = async () =>
        (await ctx.storage.get<Devices>(DEVICES))?.value ?? [];
      const remove = async (address: string) => {
        await ctx.storage.update<Devices>(DEVICES, (all) =>
          all?.filter((d) => d.subscription.endpoint !== address),
        );
        ctx.ui.push("changed", null);
      };
      async function send(device: Device, alert: Alert, keys: VapidKeys) {
        const target: NotificationTarget = {
          home: ctx.home.id,
          machine: device.machine,
          session: alert.session,
          workflow: alert.workflow,
        };
        // Browser-visible text is composed in the worker. No prompts, commands,
        // titles, paths or error details are included in the notification.
        const status = await deliver(
          ctx,
          device.subscription,
          JSON.stringify({ category: alert.category, target }),
          keys,
        );
        if (status === 404 || status === 410)
          await remove(device.subscription.endpoint);
        if (status < 200 || status >= 300)
          throw new PluginError(
            "upstream",
            "Push delivery failed (" + status + ").",
          );
      }
      async function notify(alert: Alert) {
        const targets = (await devices()).filter(
          (device) =>
            alert.category !== "test" && device.preferences[alert.category],
        );
        if (!targets.length || ctx.signal.aborted) return;
        const keys = await signingKeys(ctx);
        const results = await Promise.allSettled(
          targets.map((device) => send(device, alert, keys)),
        );
        if (results.some((result) => result.status === "rejected"))
          ctx.logger.warn("Some devices could not receive a notification.");
      }
      const workflow = ctx.get("workflow");
      const states = new Map<string, string>();
      async function watchWorkflows(baseline: boolean) {
        if (!workflow || !(await devices()).length) return;
        const summaries = await workflow.list();
        const known = new Set(summaries.map((item) => item.key));
        for (const key of states.keys())
          if (!known.has(key)) states.delete(key);
        for (const item of summaries) {
          const previous = states.get(item.key);
          states.set(item.key, item.status);
          if (
            !baseline &&
            previous &&
            previous !== item.status &&
            (item.status === "completed" || item.status === "failed")
          ) {
            await notify({ category: item.status, workflow: item.key });
          }
        }
      }
      const start = () => {
        subscribe?.();
        void watchWorkflows(true).catch(() =>
          ctx.logger.warn(
            "Workflow notifications are waiting for the workflow list.",
          ),
        );
      };
      if ((await devices()).length) start();
      ctx.on("workflow/changed", () => watchWorkflows(false));
      ctx.on("turn/completed", ({ threadId }) =>
        notify({ category: "completed", session: threadId }),
      );
      ctx.on("turn/failed", ({ threadId }) =>
        notify({ category: "failed", session: threadId }),
      );
      ctx.on("thread/interactions-changed", ({ threadId, pending, kind }) => {
        if (pending)
          return notify({
            category: kind === "approval" ? "approval" : "question",
            session: threadId,
          });
      });
      const find = async (input: unknown) => {
        const address = endpoint(serviceInput(input));
        return (await devices()).find(
          (device) => device.subscription.endpoint === address,
        );
      };
      ctx.provide(
        NOTIFICATIONS,
        {
          async publicKey() {
            return (await signingKeys(ctx)).publicKey;
          },
          async status(input: unknown) {
            return (await find(input))?.preferences ?? null;
          },
          async enable(input: unknown) {
            const device = parseDevice(input);
            await ctx.storage.update<Devices>(DEVICES, (all) => {
              const rest = (all ?? []).filter(
                (d) => d.subscription.endpoint !== device.subscription.endpoint,
              );
              if (rest.length >= MAX_DEVICES)
                throw new PluginError(
                  "conflict",
                  "The device limit for this home has been reached.",
                );
              return [...rest, device];
            });
            start();
            ctx.ui.push("changed", null);
            return device.preferences;
          },
          async disable(input: unknown) {
            await remove(endpoint(serviceInput(input)));
            return true;
          },
          async test(input: unknown) {
            const device = await find(input);
            if (!device)
              throw new PluginError(
                "not-found",
                "Enable notifications on this device first.",
              );
            await send(device, { category: "test" }, await signingKeys(ctx));
            return true;
          },
        },
        { expose: ["publicKey", "status", "enable", "disable", "test"] },
      );
    },
  };
}
