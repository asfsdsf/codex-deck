import { useEffect, useState } from "react";
import type { CodexHomeDescriptor } from "@codex-deck/api";
import type { AiSessionView, BridgeSessionSummary } from "../../plugin-sdk";
import { useAgentDraft } from "../../builtin-plugins/agents/use-agent-composer";
import { apiCodexHomeId } from "../codex-home-scope";
import { createPluginApi } from "../deck-plugins-api";
import { useNewSessionCheckout } from "../hooks/use-new-session-checkout";
import { getProjectsByActivity } from "../left-pane-list-items";
import { newSessionDraft, type NewSessionDraft } from "../new-session-checkout";

export interface AssistantDraft {
  current: string;
  setup?: NewSessionDraft;
  /** Opaque identity for draft plugins. Never pass them the message buffer. */
  agentDraft: object;
}

/** Follow the caller's folder until the user explicitly chooses a target.
 * Each destination keeps its own choice alongside its unsent text. */
export function useAiDraft(
  home: CodexHomeDescriptor | undefined,
  defaultCwd: string | null,
  view: AiSessionView | null | undefined,
  buffer: AssistantDraft,
  busy: boolean,
) {
  const [choice, setChoice] = useState(buffer.setup);
  const [projects, setProjects] = useState<string[]>([]);
  const homeId = home?.id ?? "";
  const active = view === null && home?.available && home.kind !== "llm";
  const draft = active ? (choice ?? newSessionDraft(defaultCwd ?? "")) : null;
  const workspace = useNewSessionCheckout(draft, homeId);
  const agent = useAgentDraft(
    home?.agentId ?? "",
    home?.kind === "agent" ? draft : null,
    busy,
    buffer.agentDraft,
  );

  useEffect(() => {
    if (!view?.session) return;
    delete buffer.setup;
    buffer.agentDraft = {};
    setChoice(undefined);
  }, [view?.session, buffer]);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const { signal } = controller;
    // Only read known sessions. Opening the picker must not start an agent.
    void createPluginApi(apiCodexHomeId(homeId))
      .callService<BridgeSessionSummary[]>(
        "bridge",
        "list",
        { home: homeId, limit: 1000 },
        { signal },
      )
      .then((sessions) => {
        if (!signal.aborted)
          setProjects(
            getProjectsByActivity(
              sessions.map(({ cwd, updatedAt }) => ({
                project: cwd,
                time: updatedAt ?? 0,
              })),
            ),
          );
      })
      .catch(() => {}); // Manual path entry still works without history.
    return () => controller.abort();
  }, [active, homeId]);

  return {
    draft,
    projects,
    workspace,
    agent,
    onChange(next: NewSessionDraft) {
      buffer.setup = next;
      setChoice(next);
    },
  };
}
