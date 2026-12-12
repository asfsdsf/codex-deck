import type { SessionListStatusProps } from "../../plugin-sdk";
import type { HeldSession } from "./types";
import type { ProcessAction } from "./store";

export type Look = "free" | "held" | "running" | "waiting" | "busy";

export interface MarkView {
  look: Look;
  /** Whether Codex Deck holds the session (Stop applies, not Start). */
  held: boolean;
  running: boolean;
  text: string;
}

/**
 * The mark's look. A running turn shows only when Codex Deck holds the
 * session, as another program's turn cannot be told from here in time.
 */
export function markView(input: {
  held: boolean;
  heldStatus?: HeldSession["status"] | null;
  pending: ProcessAction | null;
  state: SessionListStatusProps["state"];
  stateLabel: string | null;
}): MarkView {
  const { held, heldStatus, pending, state, stateLabel } = input;
  if (pending === "start")
    return { look: "busy", held, running: false, text: "Starting…" };
  if (pending === "stop" || heldStatus === "stopping")
    return { look: "busy", held: true, running: false, text: "Stopping…" };
  if (!held)
    return {
      look: "free",
      held: false,
      running: false,
      text: "Not open in Codex Deck",
    };
  if (state === "waiting")
    return {
      look: "waiting",
      held: true,
      running: true,
      text: stateLabel ?? "Waiting for you",
    };
  if (heldStatus === "active" || state === "running")
    return {
      look: "running",
      held: true,
      running: true,
      text: "Running in Codex Deck",
    };
  return {
    look: "held",
    held: true,
    running: false,
    text:
      heldStatus === "error"
        ? "Open in Codex Deck · Codex reported an error"
        : "Open in Codex Deck",
  };
}
