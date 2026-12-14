import { useCallback, useEffect, useRef, useState } from "react";
import type { ViewProps } from "../../plugin-sdk";
import { getSelectedRemoteMachineId } from "../../web/api";
import { usePluginCtx } from "../../web/plugin-host/react";
import {
  categories,
  defaults,
  type Category,
  type Preferences,
} from "./manifest";

function unavailable() {
  if (!window.isSecureContext)
    return "Open Codex Deck over HTTPS or on localhost to enable push notifications.";
  if (
    !(
      "Notification" in window &&
      "serviceWorker" in navigator &&
      "PushManager" in window
    )
  )
    return "Push is unavailable in this browser. On iPhone or iPad, add Codex Deck to your Home Screen and open it there.";
  return null;
}

async function scopeFor(machine: string | null, home: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify([machine, home])),
  );
  return (
    "/deck-push/" +
    Array.from(new Uint8Array(digest), (n) =>
      n.toString(16).padStart(2, "0"),
    ).join("") +
    "/"
  );
}

async function register(scope: string) {
  const registration = await navigator.serviceWorker.register("/deck-push.js", {
    scope,
  });
  const worker =
    registration.installing ?? registration.waiting ?? registration.active;
  if (!worker) throw new Error("The notification service could not start.");
  if (worker.state !== "activated")
    await new Promise<void>((resolve, reject) => {
      const finish = () => {
        worker.removeEventListener("statechange", check);
        clearTimeout(timeout);
        if (worker.state === "activated") resolve();
        else
          reject(
            new Error("The notification service did not start. Please retry."),
          );
      };
      const check = () => {
        if (worker.state === "activated" || worker.state === "redundant")
          finish();
      };
      const timeout = setTimeout(finish, 15_000);
      worker.addEventListener("statechange", check);
      check();
    });
  return registration;
}

function applicationServerKey(encoded: string) {
  return Uint8Array.from(
    atob(encoded.replace(/-/g, "+").replace(/_/g, "/")),
    (c) => c.charCodeAt(0),
  );
}

const button =
  "rounded-lg border border-zinc-700 px-3 py-2 text-xs font-medium hover:bg-zinc-800 disabled:opacity-50";

export default function NotificationSettings({ context, active }: ViewProps) {
  const plugin = usePluginCtx()!;
  const machine =
    context.connection === "remote" ? getSelectedRemoteMachineId() : null;
  const reason = unavailable();
  const [preferences, setPreferences] = useState(defaults);
  const [subscription, setSubscription] = useState<PushSubscription | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const version = useRef(0);
  const refresh = useCallback(async () => {
    if (reason || !active) return;
    const request = ++version.current;
    try {
      const scope = await scopeFor(machine, context.homeId);
      const worker = await navigator.serviceWorker.getRegistration(scope);
      const sub =
        worker?.scope === new URL(scope, location.href).href
          ? await worker.pushManager.getSubscription()
          : null;
      const choices =
        sub &&
        (await plugin.server.call<Preferences | null>("status", {
          endpoint: sub.endpoint,
        }));
      if (request !== version.current) return;
      setSubscription(choices ? sub : null);
      if (choices) setPreferences(choices);
    } catch (e) {
      if (request === version.current) setError(String(e));
    } finally {
      if (request === version.current) setLoading(false);
    }
  }, [active, plugin, reason, machine, context.homeId]);
  useEffect(() => {
    if (!active || reason) return;
    void refresh();
    const off = plugin.events.onPush("changed", () => void refresh());
    const resync = plugin.events.onResync(() => void refresh());
    window.addEventListener("focus", refresh);
    return () => {
      ++version.current;
      off();
      resync();
      window.removeEventListener("focus", refresh);
    };
  }, [refresh, plugin, active, reason]);
  async function perform(action: () => Promise<string>) {
    if (busy) return;
    ++version.current;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      setStatus(await action());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }
  async function save(next: Preferences) {
    let sub = subscription;
    if (!sub) {
      const permission = await Notification.requestPermission();
      if (permission !== "granted")
        throw new Error(
          "Allow notifications in your browser's site settings and try again.",
        );
      const key = await plugin.server.call<string>("publicKey");
      const worker = await register(await scopeFor(machine, context.homeId));
      const existing = await worker.pushManager.getSubscription();
      const bytes = applicationServerKey(key);
      const oldKey = existing?.options.applicationServerKey;
      if (
        existing &&
        oldKey &&
        String(new Uint8Array(oldKey)) !== String(bytes)
      )
        await existing.unsubscribe();
      sub = await worker.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: bytes,
      });
    }
    const choices = await plugin.server.call<Preferences>("enable", {
      subscription: sub.toJSON(),
      machine,
      preferences: next,
    });
    setSubscription(sub);
    setPreferences(choices);
    return "Notification preferences saved.";
  }
  if (reason)
    return (
      <p
        role="status"
        className="rounded-lg bg-zinc-900 p-3 text-sm text-zinc-400"
      >
        {reason}
      </p>
    );
  const blocked = Notification.permission === "denied";
  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
        <div>
          <p className="font-medium">Browser push</p>
          <p className="mt-1 text-xs text-zinc-400">
            {loading
              ? "Checking this device…"
              : blocked
                ? "Blocked by browser settings"
                : subscription
                  ? "On for this device"
                  : "Off for this device"}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {subscription && (
            <button
              className={button}
              disabled={busy || blocked}
              onClick={() =>
                void perform(async () => {
                  await plugin.server.call("test", {
                    endpoint: subscription.endpoint,
                  });
                  return "Test sent. Check your device notifications.";
                })
              }
            >
              Send test
            </button>
          )}
          <button
            className={button}
            disabled={busy || loading || (!subscription && blocked)}
            onClick={() =>
              void perform(async () => {
                if (!subscription) return save(preferences);
                await plugin.server.call("disable", {
                  endpoint: subscription.endpoint,
                });
                setSubscription(null);
                await subscription.unsubscribe();
                return "Notifications disabled on this device.";
              })
            }
          >
            {subscription ? "Disable notifications" : "Enable notifications"}
          </button>
        </div>
      </div>
      <fieldset disabled={busy || loading} className="divide-y divide-zinc-800">
        <legend className="mb-1 font-medium">Notify me about</legend>
        {(Object.keys(categories) as Category[]).map((key) => (
          <label
            key={key}
            className="flex cursor-pointer items-center justify-between gap-3 py-3 text-zinc-300"
          >
            {categories[key]}
            <input
              type="checkbox"
              className="h-4 w-4 accent-[var(--deck-accent)]"
              checked={preferences[key]}
              onChange={(e) => {
                const next = { ...preferences, [key]: e.target.checked };
                setPreferences(next);
                if (subscription) {
                  void perform(async () => {
                    try {
                      return await save(next);
                    } catch (cause) {
                      setPreferences(preferences);
                      throw cause;
                    }
                  });
                }
              }}
            />
          </label>
        ))}
      </fieldset>
      {blocked && (
        <p className="text-xs text-amber-400">
          Allow notifications in your browser’s site settings to receive alerts.
        </p>
      )}
      {status && (
        <p role="status" className="text-xs text-zinc-400">
          {status}
        </p>
      )}
      {error && (
        <p role="alert" className="break-words text-xs text-rose-400">
          {error}
        </p>
      )}
    </div>
  );
}
