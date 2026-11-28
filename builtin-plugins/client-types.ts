import type { ComponentType } from "react";
import type { UiPiece, ViewProps } from "../plugin-sdk";

/**
 * Built-in panes and layouts that the app shell renders with its own prop
 * bags (session list, terminal, workflow, right-pane tools, the layouts)
 * instead of `ViewProps`. The shell knows their real props; the registry
 * only stores the piece.
 */
export function shellPiece<P>(component: ComponentType<P>): UiPiece<ViewProps> {
  return component as unknown as UiPiece<ViewProps>;
}
