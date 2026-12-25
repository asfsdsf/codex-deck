import type { AiSourceContext } from "./ai-types";
import type { BridgeHomeKind } from "./types";

function sanitizeSingleLine(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.replace(/[\r\n]+/g, " ").trim();
  return normalized || null;
}

export function aiSourceHomeKindLabel(homeKind: BridgeHomeKind): string {
  if (homeKind === "agent") return "Agent home";
  if (homeKind === "chat") return "Chat provider";
  return "Codex home";
}

export function describeAiSourceHome(
  source: Pick<AiSourceContext, "homeKind" | "origin" | "homeLabel">,
): string {
  const kind = aiSourceHomeKindLabel(source.homeKind);
  const origin = sanitizeSingleLine(source.origin) ?? source.origin;
  const label = sanitizeSingleLine(source.homeLabel);
  return label && label !== origin
    ? `${kind} "${label}" (${origin})`
    : `${kind} ${origin}`;
}

export function describeAiSourceContext(source: AiSourceContext): string {
  const parts = [
    describeAiSourceHome(source),
    `session: ${sanitizeSingleLine(source.sessionId) ?? "none"}`,
  ];
  const cwd = sanitizeSingleLine(source.cwd);
  if (cwd) parts.push(`project: ${cwd}`);
  return parts.join(", ");
}

export function hasAiSourceContextChanged(
  previous: AiSourceContext,
  current: AiSourceContext,
): boolean {
  return (
    previous.homeKind !== current.homeKind ||
    previous.origin !== current.origin ||
    sanitizeSingleLine(previous.sessionId) !==
      sanitizeSingleLine(current.sessionId)
  );
}

/**
 * Format a single-line Markdown blockquote note describing a change in the
 * user's active session and/or source home (Codex home, Agent home, or Chat
 * provider). Returns null when neither changed.
 */
export function formatAiSourceContextChangeNote(
  previous: AiSourceContext,
  current: AiSourceContext,
): string | null {
  const homeChanged =
    previous.homeKind !== current.homeKind ||
    previous.origin !== current.origin;
  const prevSession = sanitizeSingleLine(previous.sessionId);
  const currSession = sanitizeSingleLine(current.sessionId);
  const sessionChanged = prevSession !== currSession;
  if (!homeChanged && !sessionChanged) return null;

  const prevCwd = sanitizeSingleLine(previous.cwd);
  const currCwd = sanitizeSingleLine(current.cwd);
  const projectSuffix =
    currCwd && currCwd !== prevCwd ? `, project: ${currCwd}` : "";
  const prevHome = describeAiSourceHome(previous);
  const currHome = describeAiSourceHome(current);
  const prevSessionLabel = prevSession ?? "none";
  const currSessionLabel = currSession ?? "none";

  if (homeChanged && sessionChanged) {
    return `> Context changed: switched from ${prevHome} (session: ${prevSessionLabel}) to ${currHome} (session: ${currSessionLabel}${projectSuffix}).`;
  }
  if (homeChanged) {
    return `> Context changed: switched from ${prevHome} to ${currHome} (session: ${currSessionLabel}${projectSuffix}).`;
  }
  return `> Context changed: session switched from ${prevSessionLabel} to ${currSessionLabel} (${currHome}${projectSuffix}).`;
}

export function prependAiSourceContextChangeNote(
  text: string,
  previous: AiSourceContext | null | undefined,
  current: AiSourceContext | null | undefined,
): string {
  if (!previous || !current) return text;
  const note = formatAiSourceContextChangeNote(previous, current);
  if (!note) return text;
  const body = text.trim();
  return body ? `${note}\n\n${body}` : note;
}
