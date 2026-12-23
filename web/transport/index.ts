import { RemoteClient } from "../remote-client";
import { getActiveCodexHomeId } from "../codex-home-scope";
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

const localTransport = createLocalTransport();
const remoteTransport = createRemoteTransport(remoteClient);

function getTransport() {
  return remoteClient.isConnected() ? remoteTransport : localTransport;
}

export function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  return getTransport().requestJson<T>(url, init);
}

// Home selection starts several Codex RPC reads together. Keep connections
// available for the session stream, conversation history, and user actions.
const MAX_LOCAL_CODEX_SNAPSHOTS = 2;
let activeSnapshots = 0;
const waitingSnapshots: (() => void)[] = [];

export async function requestCodexSnapshot<T>(
  url: string,
  init?: RequestInit,
): Promise<T> {
  if (remoteClient.isConnected())
    return remoteTransport.requestJson<T>(url, init);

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

export function subscribeConversationHoverSettings(
  handlers: ConversationHoverSettingsHandlers,
): () => void {
  return getTransport().subscribeConversationHoverSettings(handlers);
}

export function subscribeCodexDeckUpdateOutput(
  handlers: CodexDeckUpdateOutputStreamHandlers,
): () => void {
  return getTransport().subscribeCodexDeckUpdateOutput(handlers);
}

export function subscribeSessionsStream(
  handlers: SessionsStreamHandlers,
): () => void {
  return getTransport().subscribeSessionsStream(handlers);
}

export function subscribeConversationStream(
  sessionId: string,
  handlers: ConversationStreamHandlers,
  options: ConversationStreamSubscriptionOptions = {},
): () => void {
  return getTransport().subscribeConversationStream(
    sessionId,
    handlers,
    options,
  );
}

export function subscribeWorkflowsStream(
  handlers: WorkflowsStreamHandlers,
): () => void {
  return getTransport().subscribeWorkflowsStream(handlers);
}

export function subscribeWorkflowDaemonStatusStream(
  handlers: WorkflowDaemonStatusStreamHandlers,
): () => void {
  return getTransport().subscribeWorkflowDaemonStatusStream(handlers);
}

export function subscribeWorkflowDetailStream(
  workflowKey: string,
  handlers: WorkflowDetailStreamHandlers,
): () => void {
  return getTransport().subscribeWorkflowDetailStream(workflowKey, handlers);
}

export function subscribeTerminalsStream(
  handlers: TerminalsStreamHandlers,
): () => void {
  return getTransport().subscribeTerminalsStream(handlers);
}

export function subscribeTerminalStream(
  handlers: TerminalStreamHandlers,
  options: TerminalStreamSubscriptionOptions,
): () => void {
  return getTransport().subscribeTerminalStream(handlers, options);
}

/**
 * Browser-visible plugin events. The transport is chosen when subscribing:
 * resubscribe after the connection mode changes.
 */
export function subscribePluginEvents(
  options: PluginEventsSubscriptionOptions,
): () => void {
  return getTransport().subscribePluginEvents(options);
}

export function subscribeOriginsChanged(onChange: () => void): () => void {
  return getTransport().subscribeOriginsChanged(onChange);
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
