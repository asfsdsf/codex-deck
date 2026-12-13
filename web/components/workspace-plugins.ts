import type { ReactNode } from "react";
import type { LeftPaneEntry } from "../../builtin-plugins/left-pane/left-pane";

/**
 * Plugin left panes in a chat or agent workspace (Screen, SpriteCubby...),
 * after the workspace's own list in the left pane's switcher.
 */
export interface WorkspacePlugins {
  entries: readonly LeftPaneEntry[];
  activeKey: string;
  onSelect: (entry: LeftPaneEntry) => void;
  /** The open plugin pane, shown in place of the list (which stays mounted). */
  pane: ReactNode;
  /** Plugin center views, laid over the conversation while one is open. */
  overlay: ReactNode;
}
