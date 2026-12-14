import { createContext } from "react";
import type { CenterViewMode } from "../../web/right-pane-routing";
import {
  readSessionListViewOptions,
  type SessionListViewOptions,
} from "../../web/session-list-model";

export interface PaneLayout {
  left: number;
  right: number;
  composer: number;
  leftHidden: boolean;
  rightHidden: boolean;
}

export interface WorkspacePreset extends PaneLayout {
  name: string;
  view: CenterViewMode;
  project: string | null;
  item: string | null;
  tool: string;
  secondary: string | null;
  fraction: number;
  list: SessionListViewOptions;
}

export const WorkspaceContext = createContext<{
  scope: string;
  capture(): Omit<WorkspacePreset, "name">;
  apply(preset: WorkspacePreset): void;
} | null>(null);

/** Old or manually edited browser state should never hide the workspace. */
export function readPresets(value: unknown): WorkspacePreset[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row) => {
    if (
      !row ||
      typeof row !== "object" ||
      !["session", "terminal", "workflow"].includes(row.view) ||
      typeof row.name !== "string" ||
      !row.name.trim() ||
      typeof row.tool !== "string" ||
      typeof row.leftHidden !== "boolean" ||
      typeof row.rightHidden !== "boolean" ||
      ![row.left, row.right, row.composer, row.fraction].every(
        Number.isFinite,
      ) ||
      ![row.project, row.item, row.secondary].every(
        (v) => v === null || typeof v === "string",
      )
    )
      return [];
    return [
      {
        ...row,
        fraction: Math.min(0.8, Math.max(0.2, row.fraction)),
        list: readSessionListViewOptions(
          { getItem: () => JSON.stringify(row.list) },
          row.view,
        ),
      },
    ];
  });
}

export function describeWorkspace(
  preset: Omit<WorkspacePreset, "name">,
): string {
  const project = preset.project?.split(/[\\/]/).filter(Boolean).at(-1);
  const view = { session: "Codex", terminal: "Terminal", workflow: "Workflow" }[
    preset.view
  ];
  const tool = preset.tool === "home" ? "Right pane" : preset.tool;
  return [
    view,
    project || "All projects",
    preset.list.density,
    preset.leftHidden && "Sidebar hidden",
    !preset.rightHidden && tool,
    !preset.rightHidden && preset.secondary,
  ]
    .filter(Boolean)
    .join(" · ");
}
