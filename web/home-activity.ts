import type {
  CodexHomeDescriptor,
  HomeActivity,
  HomeActivityResponse,
} from "@codex-deck/api";
import { emptyHomeActivity } from "../api/home-activity";

export type ActivityFilter = "running" | "waiting";

/** A picker shortcut is temporary. Other homes keep their saved filters. */
export interface SessionListActivity {
  summary?: HomeActivity;
  request: { show: ActivityFilter } | null;
  clear: () => void;
}
export type ActivityLook =
  | "free"
  | "idle"
  | "running"
  | "waiting"
  | "starting"
  | "error"
  | "unknown";

export interface HomeActivityView {
  look: ActivityLook;
  /** A short second line for the home menu. */
  note: string;
  description: string;
  /** Extra context shown above the counts in the popover. */
  detail?: string;
  summary: HomeActivity;
}

export function activityForHome(
  activity: HomeActivityResponse["activity"] | null | undefined,
  id: string,
) {
  return activity && Object.prototype.hasOwnProperty.call(activity, id)
    ? activity[id]
    : undefined;
}

/** No entry means the home has no process yet. A failed read is distinct. */
export function homeActivityView(
  home: CodexHomeDescriptor,
  activity: HomeActivityResponse["activity"] | null | undefined,
): HomeActivityView {
  const summary =
    activityForHome(activity, home.id) ??
    emptyHomeActivity(home.kind === "agent" ? "down" : undefined);
  if (!home.available || !activity) {
    const note = !home.available
      ? home.unavailableReason || "Unavailable"
      : activity === null
        ? "Activity unavailable"
        : "Checking activity…";
    return {
      look: home.available ? "unknown" : "error",
      note,
      description: note,
      detail: note,
      summary,
    };
  }

  const { open, running, waiting, state } = summary;
  const counts = [
    waiting.length && waiting.length + " waiting",
    running.length && running.length + " running",
  ]
    .filter(Boolean)
    .join(" · ");
  let failure = summary.error;
  if (state === "failed") failure ||= "Codex server unavailable";
  if (state === "failing") failure ||= "Session failed to open";

  let look: ActivityLook = open ? "idle" : "free";
  let note = open ? open + " open" : "";
  let detail = failure;
  if (state === "down" && home.kind === "agent") detail ||= "Agent stopped";
  if (state === "starting" || state === "opening") {
    look = "starting";
    note = state === "starting" ? "Starting…" : "Opening session…";
    detail = note;
  }
  if (running.length) look = "running";
  if (failure) {
    look = "error";
    note = "Needs attention";
  }
  if (waiting.length) look = "waiting";
  const description =
    [counts || (open && open + " open"), detail].filter(Boolean).join(" · ") ||
    (home.kind === "llm" ? "No active replies" : "No open sessions");
  return { look, note: counts || note, description, detail, summary };
}
