import { useEffect, useState } from "react";
import { Loader2, SkipForward, Sparkles, X } from "lucide-react";
import type {
  FirstMessageJobResponse,
  FirstMessageStartResponse,
} from "../../api/plugins/http-types";
import type { PluginSessionStatus } from "../../plugin-sdk";
import type { SessionRowExtension } from "../../builtin-plugins/sessions/types";
import { PluginMount } from "../plugin-host/mount";
import {
  filterEntriesForHomeKind,
  useDeckContext,
  usePluginClients,
  useSessionTips,
  useSessionToggles,
} from "../plugin-host/react";
import type {
  PluginSessionTipState,
  PluginSessionToggleState,
} from "../plugin-host/registry";
import { resolvePluginIcon } from "../plugins/plugin-icon";

export interface PluginHookWaitBannerProps {
  pluginName: string;
  waitingLabel: string;
  detail?: string;
  startedAt: number;
  plugins?: Array<{ id: string; name: string; waitingLabel: string }>;
  completedCount?: number;
  variant?: "inline" | "composer";
  onSkip?: () => void;
  onCancel?: () => void;
}

function formatElapsedSeconds(startedAt: number, now: number): string {
  const elapsed = Math.max(0, (now - startedAt) / 1000);
  if (elapsed < 60) return `${elapsed.toFixed(1)}s`;
  const mins = Math.floor(elapsed / 60);
  const secs = Math.floor(elapsed % 60);
  return `${mins}m ${secs}s`;
}

export function PluginHookWaitingBanner({
  pluginName,
  waitingLabel,
  detail,
  startedAt,
  plugins = [],
  completedCount = 0,
  variant = "inline",
  onSkip,
  onCancel,
}: PluginHookWaitBannerProps) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(timer);
  }, []);
  const elapsed = formatElapsedSeconds(startedAt, now);
  const total = plugins.length;
  const stepText =
    total > 1 ? `Step ${Math.min(completedCount + 1, total)}/${total}` : null;

  if (variant === "composer") {
    return (
      <div
        role="status"
        aria-live="polite"
        data-plugin-hook-waiting="composer"
        className="mx-3 mt-2 flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-cyan-500/35 bg-cyan-500/10 px-2.5 py-1.5 text-xs text-cyan-200"
      >
        <Loader2
          className="h-3.5 w-3.5 shrink-0 animate-spin text-cyan-400"
          aria-hidden="true"
        />
        <span className="shrink-0 font-medium">{pluginName}</span>
        <span className="min-w-0 flex-1 truncate text-cyan-100/85">
          {detail || waitingLabel}
        </span>
        <span className="shrink-0 font-mono text-[11px] text-cyan-300/80 tabular-nums">
          {elapsed}
        </span>
        {onSkip ? (
          <button
            type="button"
            onClick={onSkip}
            className="inline-flex h-6 shrink-0 items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/15 px-2 text-[11px] font-medium text-cyan-100 transition-colors hover:bg-cyan-500/25 cursor-pointer"
            title="Skip plugin processing and send original message now"
          >
            <SkipForward className="h-3 w-3" aria-hidden="true" />
            <span>Skip</span>
          </button>
        ) : null}
        {onCancel ? (
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-cyan-200 transition-colors hover:bg-cyan-500/20 cursor-pointer"
            title="Cancel sending and restore draft"
            aria-label="Cancel sending and restore draft"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      data-plugin-hook-waiting="inline"
      className="relative mx-auto my-3 w-full max-w-(--app-conversation-max-width) overflow-hidden rounded-xl border border-cyan-500/35 bg-zinc-900/85 shadow-sm"
    >
      <div className="plugin-hook-shimmer-bar" aria-hidden="true" />
      <div className="flex flex-wrap items-start gap-3 px-4 py-3.5">
        <div className="relative mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-cyan-500/30 bg-cyan-500/12 text-cyan-400">
          <Sparkles className="h-4 w-4" aria-hidden="true" />
          <span
            aria-hidden="true"
            className="plugin-hook-ping absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-cyan-400"
          />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-zinc-100">
              Waiting for {pluginName}
            </span>
            {stepText ? (
              <span className="rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-medium text-cyan-300">
                {stepText}
              </span>
            ) : null}
            <span className="ml-auto inline-flex items-center gap-1.5 font-mono text-[11px] text-zinc-400 tabular-nums">
              <Loader2
                className="h-3 w-3 animate-spin text-cyan-400"
                aria-hidden="true"
              />
              {elapsed}
            </span>
          </div>
          <p className="mt-1 text-xs font-medium text-zinc-200">
            {waitingLabel}
          </p>
          {detail && detail !== waitingLabel ? (
            <p className="mt-0.5 break-words text-xs text-zinc-400">{detail}</p>
          ) : null}
          <p className="mt-1.5 text-[11px] text-zinc-500">
            Your first message will be sent to Codex as soon as prompt
            allocation finishes.
          </p>
          {onSkip || onCancel ? (
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              {onSkip ? (
                <button
                  type="button"
                  onClick={onSkip}
                  className="inline-flex min-h-7 items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-800/70 px-2.5 py-1 text-xs font-medium text-zinc-200 transition-colors hover:bg-zinc-800 cursor-pointer"
                >
                  <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Skip &amp; send original</span>
                </button>
              ) : null}
              {onCancel ? (
                <button
                  type="button"
                  onClick={onCancel}
                  className="inline-flex min-h-7 items-center gap-1 rounded-md px-2 py-1 text-xs text-zinc-400 transition-colors hover:bg-zinc-800/60 hover:text-zinc-200 cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Cancel</span>
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** A first-message job the composer waits for (see FirstMessageJobResponse). */
export interface FirstMessageWait {
  jobId: string | null;
  homeId: string;
  startedAt: number;
  chain: FirstMessageStartResponse["chain"];
  step: FirstMessageJobResponse["step"];
  progress: string | null;
}

/** Banner props for a first-message job: the running step of its chain. */
export function describeFirstMessageWait(
  wait: FirstMessageWait,
  pluginName: (pluginId: string) => string,
): Omit<PluginHookWaitBannerProps, "variant" | "onSkip" | "onCancel"> {
  const label = (pluginId: string, value: string | null) =>
    value ?? `Waiting for ${pluginName(pluginId)}…`;
  const plugins = wait.chain.map(({ pluginId, label: value }) => ({
    id: pluginId,
    name: pluginName(pluginId),
    waitingLabel: label(pluginId, value),
  }));
  const active = wait.step ?? wait.chain[0] ?? null;
  const index = active
    ? wait.chain.findIndex((step) => step.pluginId === active.pluginId)
    : -1;
  return {
    pluginName: active ? pluginName(active.pluginId) : "plugins",
    waitingLabel: active
      ? label(active.pluginId, active.label)
      : "Preparing your first message…",
    detail: wait.progress ?? undefined,
    startedAt: wait.startedAt,
    plugins,
    completedCount: Math.max(0, index),
  };
}

export function describePluginStatus(
  status: PluginSessionStatus | undefined,
): string | undefined {
  if (!status) return undefined;
  const phase = status.phase.replaceAll("_", " ");
  return status.reason ? `${phase}: ${status.reason}` : phase;
}

/**
 * Session-row extensions for every registered session toggle: the row shows
 * the toggle's icon while it is on, the hover card shows the plugin's status,
 * and the row menu switches it.
 */
export function buildDeckPluginSessionRowExtensions(
  toggles: readonly PluginSessionToggleState[],
  threadId: string,
  statusOf: (
    pluginId: string,
    threadId: string,
  ) => PluginSessionStatus | undefined = () => undefined,
): SessionRowExtension[] {
  return toggles.map((toggle) => {
    const active = toggle.isOn(threadId);
    return {
      id: toggle.pluginId,
      label: toggle.label,
      icon: resolvePluginIcon(toggle.icon),
      indicator: toggle.indicator,
      active,
      detail: active
        ? describePluginStatus(statusOf(toggle.pluginId, threadId))
        : undefined,
      // A refused change is reverted and shown as a toast by the registry.
      onToggle: () => toggle.set(threadId, !active).catch(() => {}),
    };
  });
}

function formatCountdown(nextAt: number | null | undefined, now: number) {
  if (!nextAt) return "";
  const seconds = Math.max(0, Math.ceil((nextAt - now) / 1000));
  return seconds >= 60
    ? `${Math.floor(seconds / 60)}m ${seconds % 60}s`
    : `${seconds}s`;
}

/** The tips to show for a thread: a status, and the toggle on (if any). */
export function visibleSessionTips(
  tips: readonly PluginSessionTipState[],
  toggles: readonly PluginSessionToggleState[],
  threadId: string | null,
): PluginSessionTipState[] {
  if (!threadId) return [];
  return tips.filter((tip) => {
    if (!tip.statuses[threadId]) return false;
    const toggle = toggles.find((item) => item.pluginId === tip.pluginId);
    return !toggle || toggle.isOn(threadId);
  });
}

function DefaultSessionTip({
  name,
  status,
  now,
  onAction,
}: {
  name: string;
  status: PluginSessionStatus;
  now: number;
  onAction: (actionId: string) => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  return (
    <div className="pointer-events-auto rounded-lg border border-zinc-700/55 bg-zinc-900/90 p-3 text-xs text-zinc-300 shadow-sm backdrop-blur">
      <p className="flex justify-between gap-2 font-medium text-zinc-100">
        <span className="min-w-0 break-words">{name}</span>
        <span className="shrink-0 tabular-nums">
          {formatCountdown(status.nextAt, now)}
        </span>
      </p>
      <p className="mt-1 capitalize">{status.phase.replaceAll("_", " ")}</p>
      {status.reason && (
        <p className="mt-1 break-words text-zinc-400">{status.reason}</p>
      )}
      {!!status.actions?.length && (
        <div className="mt-2 flex flex-wrap justify-end gap-2">
          {status.actions.map((action) => (
            <button
              key={action.id}
              type="button"
              disabled={pending}
              className="min-h-8 rounded-md border border-zinc-700/55 px-2.5 py-1 text-xs text-zinc-200 transition-colors hover:bg-zinc-800/70 focus-visible:outline-2 focus-visible:outline-cyan-500 disabled:opacity-50"
              onClick={() => {
                setPending(true);
                void onAction(action.id)
                  .catch(() => {})
                  .finally(() => setPending(false));
              }}
            >
              {action.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Status tips of plugins for the selected session (`ctx.session.tip`): the
 * app's default card, or the plugin's own piece when it registered one.
 */
export function DeckPluginSessionTips({
  threadId,
  pluginName,
}: {
  threadId: string | null;
  pluginName: (pluginId: string) => string;
}) {
  const tips = useSessionTips();
  const toggles = useSessionToggles();
  const clients = usePluginClients();
  const context = useDeckContext();
  const [now, setNow] = useState(Date.now());
  const visible = visibleSessionTips(
    filterEntriesForHomeKind(tips, clients, context?.homeKind),
    toggles,
    threadId,
  );
  const ticking = visible.some((tip) => tip.statuses[threadId!]?.nextAt);
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  if (!threadId || !visible.length) return null;
  return (
    <aside
      aria-label="Session plugin status"
      className="pointer-events-none fixed right-3 bottom-[calc(env(safe-area-inset-bottom)+7rem)] z-30 max-h-[35dvh] w-72 max-w-[calc(100vw-1.5rem)] space-y-2 overflow-y-auto sm:right-5"
    >
      {visible.map((tip) => {
        const status = tip.statuses[threadId];
        const runAction = (actionId: string) =>
          tip.runAction(threadId, actionId);
        return tip.component && context ? (
          <div key={tip.key} className="pointer-events-auto">
            <PluginMount
              piece={tip.component}
              props={{
                context: { ...context, threadId },
                threadId,
                status,
                runAction,
              }}
              isolation={tip.isolation}
              pluginId={tip.pluginId}
            />
          </div>
        ) : (
          <DefaultSessionTip
            key={tip.key}
            name={pluginName(tip.pluginId)}
            status={status}
            now={now}
            onAction={runAction}
          />
        );
      })}
    </aside>
  );
}
