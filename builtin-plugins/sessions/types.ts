import type { ComponentType } from "react";
import type {
  SessionListSearchResultProps,
  SessionListStatusProps,
} from "../../plugin-sdk";
import type { SessionStatus } from "../../web/session-status";
import type {
  SessionListModelItem,
  SessionRowState,
} from "../../web/session-list-model";

export interface SessionListItem extends SessionListModelItem {
  workflowRoleLabel?: string | null;
  sessionType?: "diff-guide" | "review" | "side";
  status?: SessionStatus;
  /** The row's state when it is not a Codex session (a workflow's status). */
  rowState?: SessionRowState;
  /** Short text beside the title, such as a workflow's tasks done. */
  badge?: { label: string; title: string };
  /** Extra lines for the hover card. */
  hoverDetails?: readonly string[];
  /** Shared Codex read receipt; absent when the app-server has none. */
  readReceipt?: "read" | "unread" | null;
  /** Named Codex project/section ("Project · Section"), if assigned. */
  organizationLabel?: string | null;
  origin?: { attached?: boolean };
  /** Whether Codex Deck holds the session, where the list knows (agent homes). */
  held?: boolean;
}

/**
 * Whose sessions a list shows. With it, plugins of the `session-list.status`
 * slot draw each row's status mark instead of the list.
 */
export type SessionStatusOrigin = SessionListStatusProps["origin"];

/** A message (and a block of it) to open a conversation at. */
export type SessionSearchTarget = NonNullable<
  Parameters<SessionListSearchResultProps["open"]>[0]
>;

/** Open a session a deep search found, with its query in the find bar. */
export type OpenSearchResult = (
  sessionId: string,
  query: string,
  target?: SessionSearchTarget,
) => void;

export type SessionRowIcon = ComponentType<{
  className?: string;
  strokeWidth?: number;
  "aria-hidden"?: boolean | "true" | "false";
}>;

/**
 * A per-session switch contributed by a plugin. The row shows `icon` while it
 * is active, the hover card shows its state, and the row menu toggles it.
 */
export interface SessionRowExtension {
  id: string;
  label: string;
  icon: SessionRowIcon;
  /** Where the row shows the icon while active; leading only fills an idle status slot. */
  indicator: "leading" | "trailing" | "none";
  active: boolean;
  /** Current plugin status for this session, shown on the hover card. */
  detail?: string;
  onToggle?: () => Promise<void>;
}

export interface SessionActions {
  onTogglePin?: (id: string) => void;
  onToggleReadReceipt?: (id: string, unread: boolean) => void;
  onArchiveSession?: (id: string) => void;
  onRequestDeleteSession?: (id: string) => void;
  onCreateSessionInProject?: (project: string) => void;
  onCopyText?: (text: string, description: string) => void;
}
