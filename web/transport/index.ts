import type { DeckTransportMeta } from "../../plugin-sdk";
import { RemoteClient } from "../remote-client";
import { getActiveCodexHomeId } from "../codex-home-scope";
import { packageTransportSignature } from "../plugin-host/composition-runtime";
import type { PluginTransportEntry } from "../plugin-host/contributions";
import type { Readable } from "../plugin-host/store";
import { createLocalTransport } from "./local";
import { createRemoteTransport } from "./remote";
import { requestLocalJson } from "./shared";
import type {
  ConversationHoverSettingsHandlers,
  CodexDeckUpdateOutputStreamHandlers,
  ConversationStreamHandlers,
  ConversationStreamSubscriptionOptions,
  PluginEventsSubscriptionOptions,
  SessionsStreamHandlers,
  TerminalsStreamHandlers,
  TerminalStreamHandlers,
  TerminalStreamSubscriptionOptions,
  WebTransport,
  WorkflowDaemonStatusStreamHandlers,
  WorkflowDetailStreamHandlers,
  WorkflowsStreamHandlers,
} from "./types";

export { createPollingSubscription } from "./shared";
export type {
  CodexDeckUpdateOutputStreamHandlers,
  ConversationStreamBatch,
  ConversationStreamHandlers,
  ConversationStreamPhase,
  ConversationStreamSubscriptionOptions,
  PluginEventsSubscriptionOptions,
  SessionsStreamHandlers,
  TerminalsStreamHandlers,
  TerminalStreamHandlers,
  TerminalStreamSubscriptionOptions,
  WorkflowDaemonStatusStreamHandlers,
  WorkflowDetailStreamHandlers,
  WorkflowsStreamHandlers,
  WebTransport,
} from "./types";

export const remoteClient = new RemoteClient();

// Home selection starts several Codex RPC reads together. Keep connections
// available for the session stream, conversation history, and user actions.
const MAX_LOCAL_CODEX_SNAPSHOTS = 2;
let activeSnapshots = 0;
const waitingSnapshots: (() => void)[] = [];

async function requestLocalCodexSnapshot<T>(
  url: string,
  init?: RequestInit,
): Promise<T> {
  const homeId = getActiveCodexHomeId();
  if (activeSnapshots < MAX_LOCAL_CODEX_SNAPSHOTS) {
    activeSnapshots++;
  } else {
    await new Promise<void>((resolve) => waitingSnapshots.push(resolve));
  }
  try {
    return await requestLocalJson<T>(url, init, homeId);
  } finally {
    const next = waitingSnapshots.shift();
    if (next) next();
    else activeSnapshots--;
  }
}

const localTransport: WebTransport = {
  ...createLocalTransport(),
  requestCodexSnapshot: requestLocalCodexSnapshot,
};
const remoteTransport: WebTransport = createRemoteTransport(remoteClient);

/** Minimal slice of PluginClientRegistry needed to compose transports. */
export interface TransportRegistryBinding {
  readonly homeId: string;
  readonly stores: {
    readonly sortedTransports: Readable<readonly PluginTransportEntry[]>;
  };
  composeTransportFor(
    base: WebTransport,
    meta: DeckTransportMeta,
  ): WebTransport;
}

let activeBinding: TransportRegistryBinding | null = null;
let activePackageSignature = "";
let cachedLocal: WebTransport | null = null;
let cachedRemote: WebTransport | null = null;
const rebindListeners = new Set<() => void>();

function notifyRebind(): void {
  for (const listener of [...rebindListeners]) listener();
}

function syncTransportBinding(binding: TransportRegistryBinding | null): void {
  const nextSignature = binding
    ? packageTransportSignature(binding.stores.sortedTransports.getSnapshot())
    : "";
  const changed = nextSignature !== activePackageSignature;
  activePackageSignature = nextSignature;
  cachedLocal = null;
  cachedRemote = null;
  if (changed) notifyRebind();
}

/**
 * Bind the active plugin registry so registered `ctx.transport` layers wrap
 * or replace local and remote requests and live streams. Only changes to
 * package layers trigger live stream rebinding.
 */
export function bindTransportRegistry(
  binding: TransportRegistryBinding | null,
): () => void {
  activeBinding = binding;
  syncTransportBinding(binding);
  if (!binding) return () => {};
  const unsubscribe = binding.stores.sortedTransports.subscribe(() => {
    if (activeBinding !== binding) return;
    syncTransportBinding(binding);
  });
  return () => {
    unsubscribe();
    if (activeBinding === binding) {
      activeBinding = null;
      syncTransportBinding(null);
    }
  };
}

function getTransport(): WebTransport {
  const connection = remoteClient.isConnected() ? "remote" : "local";
  const base = connection === "remote" ? remoteTransport : localTransport;
  if (!activeBinding || !activePackageSignature) return base;
  if (connection === "remote") {
    cachedRemote ??= activeBinding.composeTransportFor(base, {
      connection,
      homeId: activeBinding.homeId,
    });
    return cachedRemote;
  }
  cachedLocal ??= activeBinding.composeTransportFor(base, {
    connection,
    homeId: activeBinding.homeId,
  });
  return cachedLocal;
}

function subscribeRebinding(
  subscribe: (transport: WebTransport) => () => void,
  onRebind?: () => void,
): () => void {
  let disposed = false;
  let currentUnsub = subscribe(getTransport());
  const listener = () => {
    if (disposed) return;
    const prev = currentUnsub;
    currentUnsub = () => {};
    try {
      prev();
    } catch {
      // Disposing an old transport layer should not block rebinding.
    }
    onRebind?.();
    if (!disposed) currentUnsub = subscribe(getTransport());
  };
  rebindListeners.add(listener);
  return () => {
    if (disposed) return;
    disposed = true;
    rebindListeners.delete(listener);
    currentUnsub();
  };
}

export function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  return getTransport().requestJson<T>(url, init);
}

export async function requestCodexSnapshot<T>(
  url: string,
  init?: RequestInit,
): Promise<T> {
  const transport = getTransport();
  return transport.requestCodexSnapshot
    ? transport.requestCodexSnapshot<T>(url, init)
    : transport.requestJson<T>(url, init);
}

export function subscribeConversationHoverSettings(
  handlers: ConversationHoverSettingsHandlers,
): () => void {
  return subscribeRebinding((transport) =>
    transport.subscribeConversationHoverSettings(handlers),
  );
}

export function subscribeCodexDeckUpdateOutput(
  handlers: CodexDeckUpdateOutputStreamHandlers,
): () => void {
  return subscribeRebinding((transport) =>
    transport.subscribeCodexDeckUpdateOutput(handlers),
  );
}

export function subscribeSessionsStream(
  handlers: SessionsStreamHandlers,
): () => void {
  return subscribeRebinding((transport) =>
    transport.subscribeSessionsStream(handlers),
  );
}

export function subscribeConversationStream(
  sessionId: string,
  handlers: ConversationStreamHandlers,
  options: ConversationStreamSubscriptionOptions = {},
): () => void {
  return subscribeRebinding(
    (transport) =>
      transport.subscribeConversationStream(sessionId, handlers, options),
    () => handlers.onReset?.(),
  );
}

export function subscribeWorkflowsStream(
  handlers: WorkflowsStreamHandlers,
): () => void {
  return subscribeRebinding((transport) =>
    transport.subscribeWorkflowsStream(handlers),
  );
}

export function subscribeWorkflowDaemonStatusStream(
  handlers: WorkflowDaemonStatusStreamHandlers,
): () => void {
  return subscribeRebinding((transport) =>
    transport.subscribeWorkflowDaemonStatusStream(handlers),
  );
}

export function subscribeWorkflowDetailStream(
  workflowKey: string,
  handlers: WorkflowDetailStreamHandlers,
): () => void {
  return subscribeRebinding((transport) =>
    transport.subscribeWorkflowDetailStream(workflowKey, handlers),
  );
}

export function subscribeTerminalsStream(
  handlers: TerminalsStreamHandlers,
): () => void {
  return subscribeRebinding((transport) =>
    transport.subscribeTerminalsStream(handlers),
  );
}

export function subscribeTerminalStream(
  handlers: TerminalStreamHandlers,
  options: TerminalStreamSubscriptionOptions,
): () => void {
  return subscribeRebinding((transport) =>
    transport.subscribeTerminalStream(handlers, options),
  );
}

/**
 * Browser-visible plugin events. The transport is chosen when subscribing:
 * resubscribe after the connection mode changes.
 */
export function subscribePluginEvents(
  options: PluginEventsSubscriptionOptions,
): () => void {
  return subscribeRebinding((transport) =>
    transport.subscribePluginEvents(options),
  );
}

export function subscribeOriginsChanged(onChange: () => void): () => void {
  return subscribeRebinding((transport) =>
    transport.subscribeOriginsChanged(onChange),
  );
}

/** Whether requests currently go through the remote relay. */
export function getTransportConnection(): "local" | "remote" {
  return remoteClient.isConnected() ? "remote" : "local";
}

export function notifyConversationMutation(sessionId: string): void {
  getTransport().notifyConversationMutation?.(sessionId);
}

export function notifyWorkflowMutation(workflowKey?: string | null): void {
  getTransport().notifyWorkflowMutation?.(workflowKey);
}

export function isRemoteLatencyLoggingEnabled(): boolean {
  return remoteClient.isLatencyLoggingEnabled();
}

export function setRemoteLatencyLoggingEnabled(enabled: boolean): void {
  remoteClient.setLatencyLoggingEnabled(enabled);
}
