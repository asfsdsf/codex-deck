import type { ComponentType } from "react";
import type { SessionStatus } from "../../web/session-status";
import type { SessionListModelItem } from "../../web/session-list-model";

export interface SessionListItem extends SessionListModelItem {
  workflowRoleLabel?: string | null;
  sessionType?: "diff-guide" | "review" | "side";
  status?: SessionStatus;
  /** Shared Codex read receipt; absent when the app-server has none. */
  readReceipt?: "read" | "unread" | null;
  /** Named Codex project/section ("Project · Section"), if assigned. */
  organizationLabel?: string | null;
  origin?: { attached?: boolean };
}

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
