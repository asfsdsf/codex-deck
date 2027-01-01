import { handleRunningTurn, type SendAction } from "./session-actions";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  AiComposerOptions,
  AiReceipt,
  AiInteractiveSendInput,
  AiSessionView,
  AiSourceContext,
} from "../../plugin-sdk";
import type { MessageComposerSubmitPayload } from "../components/message-composer";
import { apiCodexHomeId } from "../codex-home-scope";
import { newIdempotencyKey } from "../codex-projects-view";
import { resolveComposerSendRoute } from "../running-turn-send";
import { usePageVisibility } from "../hooks/use-page-visibility";
import { PluginEventHub } from "../plugin-host/events";
import type { PluginClientRegistry } from "../plugin-host/registry";
import { subscribePluginEvents } from "../transport";
import {
  assistantKey,
  formatAiSourceContextChangeNote,
  messageOf,
  type AiLaunch,
} from "./assistant";

/** Mounted for just one icon and destination. All calls name the destination's
 * runtime explicitly, even when another home is showing behind the window. */
export function useAiSession(
  registry: PluginClientRegistry,
  launch: AiLaunch,
  homeId: string,
) {
  const visible = usePageVisibility();
  const runtime = apiCodexHomeId(homeId);
  const key = useMemo(
    () => assistantKey(launch),
    [launch.pluginUuid, launch.pluginId, launch.id],
  );
  const binding = useMemo(() => ({ key, homeId }), [key, homeId]);
  const pluginId = launch.pluginId;
  const [view, setView] = useState<AiSessionView | null>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [outgoing, setOutgoing] = useState<MessageComposerSubmitPayload | null>(
    null,
  );
  const retry = useRef<AiInteractiveSendInput | null>(null);
  const refresh = useRef(() => {});
  const mutating = useRef(false);
  const version = useRef(0);

  useEffect(() => {
    if (!visible || !homeId) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reading = false;
    let again = false;
    let session: string | undefined;
    const read = async () => {
      if (signal.aborted || mutating.current) return;
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      clearTimeout(timer);
      const generation = version.current;
      let interval = 30_000;
      try {
        const next = await registry.callService<AiSessionView | null>({
          service: "ai",
          method: "get",
          params: { ...binding, includeMessages: true },
          pluginId,
          signal,
        });
        if (signal.aborted || generation !== version.current) return;
        session = next?.session;
        setView(next);
        setLoadError("");
        setOutgoing(null);
        if (
          next?.running ||
          next?.waiting ||
          next?.codexQueue?.items.length ||
          (next && !next.turns.length && !next.error && !next.needsPreset)
        )
          interval = launch.context.connection === "remote" ? 2000 : 900;
      } catch (error) {
        if (!signal.aborted && generation === version.current)
          setLoadError(messageOf(error));
        interval = 5000;
      } finally {
        reading = false;
        if (!signal.aborted) {
          timer = setTimeout(read, again ? 0 : interval);
          again = false;
        }
      }
    };
    const wake = () => {
      void read();
    };
    refresh.current = wake;
    // Share the page's subscription, or follow the other runtime only while
    // its assistant is open. The transport handles SSE and encrypted polling.
    const ownHub = runtime === registry.homeId ? registry.hub : null;
    const hub =
      ownHub ??
      new PluginEventHub({ homeId: runtime, subscribe: subscribePluginEvents });
    const stops = [
      hub.onResync(wake),
      hub.on({
        pluginId: null,
        type: "ai/changed",
        listener(event) {
          if ((event.payload as { homeId?: string })?.homeId === homeId) wake();
        },
      }),
      hub.on({
        pluginId: null,
        type: "bridge/turn-ended",
        listener(event) {
          if (session && event.threadId === session) wake();
        },
      }),
    ];
    if (!ownHub) hub.start();
    wake();
    return () => {
      refresh.current = () => {};
      controller.abort();
      clearTimeout(timer);
      stops.forEach((stop) => stop());
      if (!ownHub) hub.dispose();
    };
  }, [
    visible,
    registry,
    runtime,
    binding,
    pluginId,
    homeId,
    launch.context.connection,
  ]);

  const mutate = async (work: () => Promise<void>) => {
    if (mutating.current) return false;
    mutating.current = true;
    version.current++;
    setBusy(true);
    setError("");
    try {
      await work();
      return true;
    } catch (cause) {
      setError(messageOf(cause));
      setOutgoing(null);
      return false;
    } finally {
      mutating.current = false;
      setBusy(false);
      refresh.current();
    }
  };
  const send = (
    message: MessageComposerSubmitPayload,
    preset: string,
    options: AiComposerOptions,
    action: SendAction = "send",
    sourceContext?: AiSourceContext,
    cwd = launch.context.cwd,
    onAccepted?: (receipt: AiReceipt) => void,
  ) =>
    mutate(async () => {
      const route = resolveComposerSendRoute({
        turnActive: !!view?.running,
        hasQueuedBacklog: !!view?.codexQueue?.items.length,
        intent: action === "queue" ? "queue" : "default",
      });
      if (view && route !== "start") {
        // Do not let an old window steer a session detached in another tab.
        const latest = await registry.callService<AiSessionView | null>({
          service: "ai",
          method: "get",
          params: { ...binding, includeMessages: true },
          pluginId,
        });
        if (
          !latest ||
          latest.session !== view.session ||
          latest.error ||
          (view.activeTurnId &&
            latest.activeTurnId &&
            latest.activeTurnId !== view.activeTurnId) ||
          (view.running ? !latest.running : !latest.codexQueue?.items.length)
        )
          throw new Error(
            "The active turn changed. Check the conversation before sending again.",
          );
        const effectiveAction = route === "queue" ? "queue" : action;
        const changeNote =
          latest.sourceContext && sourceContext
            ? formatAiSourceContextChangeNote(
                latest.sourceContext,
                sourceContext,
              )
            : null;
        const willInterruptOnly =
          latest.kind === "codex" && effectiveAction === "interrupt";
        const runningMessage =
          changeNote && !willInterruptOnly
            ? {
                ...message,
                text: message.text.trim()
                  ? `${changeNote}\n\n${message.text.trim()}`
                  : changeNote,
              }
            : message;
        if (await handleRunningTurn(latest, runningMessage, effectiveAction)) {
          if (changeNote && sourceContext) {
            await registry
              .callService({
                service: "ai",
                method: "syncContext",
                params: {
                  ...binding,
                  session: latest.session,
                  sourceContext,
                },
                pluginId,
              })
              .catch(() => {});
          }
          return;
        }
      }
      const { text, images } = message;
      const composer = images.length
        ? { ...options, attachments: images }
        : options;
      const expectedSession = view?.session ?? null;
      const changeNote =
        view?.sourceContext && sourceContext
          ? formatAiSourceContextChangeNote(view.sourceContext, sourceContext)
          : null;
      setOutgoing(
        changeNote
          ? {
              ...message,
              text: text.trim()
                ? `${changeNote}\n\n${text.trim()}`
                : changeNote,
            }
          : message,
      );
      // Reuse only the id. Rebuild the preset in case the user stopped
      // sharing recent messages between a failed attempt and a retry.
      const previous = retry.current;
      retry.current = {
        ...binding,
        text,
        composer,
        ...(sourceContext ? { sourceContext } : {}),
        requestId:
          previous?.text === text &&
          previous.cwd === (view ? undefined : cwd) &&
          JSON.stringify(previous.composer) === JSON.stringify(composer) &&
          JSON.stringify(previous.sourceContext) ===
            JSON.stringify(sourceContext) &&
          previous.expectedSession === expectedSession
            ? previous.requestId
            : newIdempotencyKey(),
        expectedSession,
        ...(!view ? { cwd, preset } : view.needsPreset ? { preset } : {}),
      };
      const result = await registry.callService<AiReceipt>({
        service: "ai",
        method: "send",
        params: retry.current,
        pluginId,
      });
      retry.current = null;
      onAccepted?.(result);
      // Make Jump available as soon as the native system accepted the turn.
      setView({
        ...result,
        sourceContext: sourceContext ?? view?.sourceContext,
        turns: view?.turns ?? [],
        messages: view?.messages,
        agentComposer: view?.agentComposer,
        codexQueue: view?.codexQueue,
        activeTurnId: result.turnId ?? undefined,
        hasEarlier: view?.hasEarlier ?? false,
        running: true,
        waiting: false,
        error: null,
      });
    });
  const unbind = () =>
    mutate(async () => {
      if (!view) return;
      await registry.callService({
        service: "ai",
        method: "unbind",
        params: { ...binding, session: view.session },
        pluginId,
      });
      retry.current = null;
      setOutgoing(null);
      setView(null);
    });

  return {
    view,
    busy,
    outgoing,
    error,
    loadError,
    setError,
    send,
    unbind,
    mutate,
    refresh: () => refresh.current(),
  };
}
