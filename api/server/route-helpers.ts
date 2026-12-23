import { getCodexDir, getSessions } from "../storage";
import { getCodexAppServerClient } from "../codex-app-server";
import type { CodexAppServerEvent, ConversationMessage } from "../storage";
import { getWorkflowSummaryByKey } from "../workflows";

export interface SessionSkillsChangedEvent {
  sessionId: string;
  path: string;
  enabled: boolean;
  effectiveEnabled: boolean;
  timestampMs: number;
}

export interface RouteContextDependencies {
  workflowRouteUnavailable: (headers: Headers) => boolean;
  resolveSessionProjectPath: (
    sessionId: string,
  ) => Promise<string | null | undefined>;
  resolveWorkflowProjectPath: (
    workflowKey: string,
  ) => Promise<string | null | undefined>;
  emitSkillsChanged: (event: SessionSkillsChangedEvent) => void;
  emitAppServerEvent: (event: CodexAppServerEvent) => void;
}

type SessionProjectResolver = (
  sessionId: string,
) => Promise<string | null | undefined>;

const extraSessionProjectResolvers = new Set<SessionProjectResolver>();

/**
 * Resolve sessions that are not Codex's (an agent's over ACP) to their
 * project folder, so the session routes (files, diff, git) serve them too.
 * The resolver answers undefined for IDs it does not know.
 */
export function addSessionProjectResolver(
  resolver: SessionProjectResolver,
): () => void {
  extraSessionProjectResolvers.add(resolver);
  return () => extraSessionProjectResolvers.delete(resolver);
}

type SessionConversationResolver = (
  sessionId: string,
) => Promise<ConversationMessage[] | undefined>;

const extraSessionConversationResolvers =
  new Set<SessionConversationResolver>();

/**
 * The transcript of a session that is not Codex's (an agent's over ACP),
 * for routes that read a session's messages (its last turn's changes).
 */
export function addSessionConversationResolver(
  resolver: SessionConversationResolver,
): () => void {
  extraSessionConversationResolvers.add(resolver);
  return () => extraSessionConversationResolvers.delete(resolver);
}

export async function resolveExternalSessionConversation(
  sessionId: string,
): Promise<ConversationMessage[] | undefined> {
  for (const resolver of extraSessionConversationResolvers) {
    const messages = await resolver(sessionId).catch(() => undefined);
    if (messages !== undefined) return messages;
  }
  return undefined;
}

export interface ExternalSessionMedia {
  mimeType: string;
  bytes: Buffer;
}

type SessionMediaResolver = (
  sessionId: string,
  sequence: number,
  hash: string,
) => Promise<ExternalSessionMedia | undefined>;

const extraSessionMediaResolvers = new Set<SessionMediaResolver>();

/**
 * Resolve media items emitted by address for non-Codex sessions (agents over
 * ACP), so `/api/conversation/:id/media/:hash` serves them lazily too.
 */
export function addSessionMediaResolver(
  resolver: SessionMediaResolver,
): () => void {
  extraSessionMediaResolvers.add(resolver);
  return () => extraSessionMediaResolvers.delete(resolver);
}

export async function resolveExternalSessionMedia(
  sessionId: string,
  sequence: number,
  hash: string,
): Promise<ExternalSessionMedia | undefined> {
  for (const resolver of extraSessionMediaResolvers) {
    const media = await resolver(sessionId, sequence, hash).catch(
      () => undefined,
    );
    if (media !== undefined) return media;
  }
  return undefined;
}

export async function resolveSessionProjectPath(
  sessionId: string,
): Promise<string | null | undefined> {
  for (const resolver of extraSessionProjectResolvers) {
    const resolved = await resolver(sessionId).catch(() => undefined);
    if (resolved !== undefined) return resolved;
  }
  const sessions = await getSessions();
  const session = sessions.find((entry) => entry.id === sessionId);
  if (session) {
    const projectPath = session.project?.trim();
    return projectPath ? projectPath : null;
  }

  const getThreadSummary = getCodexAppServerClient().getThreadSummary;
  if (typeof getThreadSummary !== "function") {
    return undefined;
  }

  try {
    const summary = await getThreadSummary(sessionId);
    const cwd = summary.cwd.trim();
    return cwd ? cwd : null;
  } catch {
    return undefined;
  }
}

export async function resolveWorkflowProjectPath(
  workflowKey: string,
): Promise<string | null | undefined> {
  const summary = await getWorkflowSummaryByKey(workflowKey, getCodexDir());
  if (!summary) {
    return undefined;
  }
  const projectPath = summary.projectRoot?.trim();
  return projectPath ? projectPath : null;
}
