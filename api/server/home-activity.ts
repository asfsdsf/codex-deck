import type { Hono } from "hono";
import type { HomeActivity, HomeActivityResponse } from "../storage";
import {
  HOME_ACTIVITY_CHANGED,
  HOME_ACTIVITY_PATH,
  RESTART_CODEX_PATH,
  STOP_IDLE_PATH,
} from "../home-activity";
import {
  getCodexAppServerClient,
  getCodexHomeActivity,
  onCodexHomeActivityChanged,
} from "../codex-app-server";
import { CodexInputError } from "../codex-input-error";
import type { CodexHomeRuntimeManager } from "../codex-home-runtime-manager";
import type { LlmConversations } from "../llm-conversations";
import type { PluginHost } from "../plugins/host";
import {
  AGENT_SESSIONS_CHANGED_EVENT,
  AGENT_STATUS_CHANGED_EVENT,
  AGENTS_PLUGIN_ID,
  type AgentsServerService,
} from "../../builtin-plugins/agents/types";
import { responseStatusForError, toErrorMessage } from "./utils";

/** Each running child reports its own summary. The main process serves the
 * combined snapshot and wakes browsers on every home's existing SSE stream. */
export function registerHomeActivity(
  app: Hono,
  options: {
    host: PluginHost;
    runtimes: CodexHomeRuntimeManager | null;
    agents: () => AgentsServerService | undefined;
    chat: LlmConversations;
  },
) {
  const { host, runtimes, agents, chat } = options;
  const snapshot = (includeOpen = true): HomeActivityResponse["activity"] => ({
    ...runtimes?.activitySnapshot(),
    main: getCodexHomeActivity(includeOpen),
    ...agents()?.homeActivity?.(includeOpen),
    ...chat.homeActivity(includeOpen),
  });
  const publish = () => {
    host.bus.publish(HOME_ACTIVITY_CHANGED, null, { client: true });
  };
  let reportToParent: ((activity: HomeActivity) => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastReport: string | undefined;
  const changed = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      // Voice transcript deltas and agent list updates can arrive many
      // times during one turn. Wake the pages only for activity changes.
      // Two different idle sessions can have identical counts.
      const activity = reportToParent
        ? { main: getCodexHomeActivity(true) }
        : snapshot();
      const serialized = JSON.stringify(activity);
      if (serialized === lastReport) return;
      lastReport = serialized;
      if (reportToParent) reportToParent(activity.main);
      else {
        publish();
        runtimes?.broadcastActivityChange();
      }
    }, 50);
  };
  const disposers = [
    onCodexHomeActivityChanged(changed),
    // A new turn can begin before its first prompt reaches the session index.
    host.bus.subscribe("codex-deck.host", "session/added", changed),
    host.bus.subscribe("codex-deck.host", "session/updated", changed),
    runtimes?.onActivityChanged(changed),
    chat.onActivityChanged(changed),
    host.bus.subscribe(
      "codex-deck.host",
      AGENT_SESSIONS_CHANGED_EVENT,
      changed,
    ),
    host.bus.subscribe("codex-deck.host", AGENT_STATUS_CHANGED_EVENT, changed),
    host.services.subscribe((names) => {
      if (names.includes(AGENTS_PLUGIN_ID)) changed();
    }),
  ];

  app.get(HOME_ACTIVITY_PATH, (c) => {
    c.header("Cache-Control", "no-store");
    // A reader may see an intermediate state inside the debounce window.
    if (timer) lastReport = undefined;
    const details = c.req.query("details");
    const activity = snapshot(details === "open" || details === "running");
    // Child summaries are cached. Project a fresh response so a picker read
    // never strips details from another page's open sessions.
    if (details !== "open") {
      for (const [id, summary] of Object.entries(activity)) {
        const { openDetails, runningDetails, ...counts } = summary;
        activity[id] = counts;
        if (details === "running" && counts.running.length) {
          activity[id].runningDetails =
            openDetails
              ?.filter((row) => row.status === "running")
              .map(({ id, title, cwd, model }) => ({
                id,
                title,
                cwd,
                model,
              })) ?? runningDetails;
        }
      }
    }
    return c.json({ activity });
  });

  // The normal ?codexHome router has already selected the owning process.
  // Never substitute the unguarded per-session Stop or history restart.
  for (const path of [STOP_IDLE_PATH, RESTART_CODEX_PATH]) {
    app.post(path, async (c) => {
      if (
        c.req.header("content-type")?.split(";")[0].trim().toLowerCase() !==
        "application/json"
      )
        return c.json({ error: "Expected application/json" }, 415);
      const client = getCodexAppServerClient();
      try {
        if (path === STOP_IDLE_PATH && client.stopIdleSessions) {
          return c.json(await client.stopIdleSessions());
        }
        if (path === RESTART_CODEX_PATH && client.restartIfIdle) {
          await client.restartIfIdle();
          return c.json({ ok: true });
        }
        return c.json(
          { error: "This Codex home does not support that action." },
          503,
        );
      } catch (error) {
        return c.json(
          { error: toErrorMessage(error) },
          error instanceof CodexInputError
            ? 409
            : responseStatusForError(error),
        );
      }
    });
  }

  return {
    publish,
    subscribe(send: (activity: HomeActivity) => void) {
      reportToParent = send;
      send(getCodexHomeActivity(true));
      return () => {
        reportToParent = undefined;
      };
    },
    dispose() {
      clearTimeout(timer);
      for (const stop of disposers) void stop?.();
      reportToParent = undefined;
    },
  };
}
