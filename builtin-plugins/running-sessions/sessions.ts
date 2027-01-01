import { createContext } from "react";
import type {
  CodexHomeDescriptor,
  HomeActivityResponse,
  Session,
} from "@codex-deck/api";
import { activityForHome } from "../../web/home-activity";
import { sessionKey } from "../agents/types";

export const RUNNING_PANE = "running";

/** Shared with the home picker and both docks, including a split right pane. */
export interface RunningSessionsState {
  homes: readonly CodexHomeDescriptor[];
  activity: HomeActivityResponse["activity"] | null | undefined;
  /** The catalog lookup failed for a home with running sessions. */
  incomplete: boolean;
  homeId: string;
  threadId: string | null;
  sessions: readonly Pick<Session, "id" | "display" | "project">[];
  refresh(): void;
}

export const RunningSessionsContext =
  createContext<RunningSessionsState | null>(null);

export function runningGroups(state: RunningSessionsState, query = "") {
  const filter = query.trim().toLowerCase();
  return state.homes.flatMap((home) => {
    const summary = activityForHome(state.activity, home.id);
    if (!summary?.running.length) return [];
    const kind =
      home.kind === "agent" ? "Agent" : home.kind === "llm" ? "Chat" : "Codex";
    const details = new Map(
      summary.runningDetails?.map((item) => [item.id, item]),
    );
    const rows = [...new Set(summary.running)].map((id) => {
      // The activity feed uses local ids. Navigation and selection use the
      // same keys as the bridge, even when two homes have identical ids.
      const threadId =
        home.kind === "agent"
          ? sessionKey(home.agentId ?? home.id.slice("agent:".length), id)
          : home.kind === "llm"
            ? home.id + "/" + id
            : id;
      const local =
        !home.kind && home.id === state.homeId
          ? state.sessions.find((item) => item.id === id)
          : undefined;
      const detail = details.get(id);
      const title = local?.display.trim() || detail?.title?.trim();
      return {
        id,
        threadId,
        title: title && title !== "(no prompt text)" ? title : id,
        cwd: local?.project || detail?.cwd,
        model: detail?.model ?? home.model,
        current: state.homeId === home.id && state.threadId === threadId,
      };
    });
    const matches = filter
      ? rows.filter(({ title, id, cwd, model }) =>
          [title, id, cwd, model, home.label, home.id, kind].some((text) =>
            text?.toLowerCase().includes(filter),
          ),
        )
      : rows;
    return matches.length ? [{ home, kind, rows: matches }] : [];
  });
}
