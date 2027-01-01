import { pinCodexHomeToApiUrl } from "../../web/codex-home-scope";
import { usePluginCtx } from "../../web/plugin-host/react";
import { requestJson } from "../../web/transport";
import { markView } from "../session-process/mark-view";
import { MarkButton } from "../session-process/status-mark";
import type { RunningSessionsState, SessionRow } from "./sessions";

/** Every row here is already held. Use the shared process menu with the
 * activity snapshot, without subscribing to another home's process store. */
export function OpenSessionMark({
  row,
  state,
  pending,
  stateLabel,
  onOpen,
}: {
  row: SessionRow;
  state: RunningSessionsState;
  pending: boolean;
  stateLabel: string | null;
  onOpen(): void;
}) {
  const ctx = usePluginCtx();
  const { status, home } = row;
  const view = markView({
    held: true,
    heldStatus: status === "error" || status === "stopping" ? status : null,
    pending: pending ? "stop" : status === "opening" ? "start" : null,
    state: status === "running" || status === "waiting" ? status : "idle",
    stateLabel,
  });
  const stop = async () => {
    const { stopping } = state.views;
    if (
      stopping.getSnapshot().has(row.key) ||
      !home.available ||
      view.look === "busy"
    )
      return;
    stopping.update((ids) => new Set(ids).add(row.key));
    try {
      // The Session API understands all three origins. homeId identifies
      // the owner even when the transport adds the selected Codex home.
      const path =
        "/api/v1/sessions/" +
        encodeURIComponent(row.threadId) +
        "/stop?homeId=" +
        encodeURIComponent(home.id);
      await requestJson(pinCodexHomeToApiUrl(path, home.id), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
    } catch (error) {
      ctx?.notify.toast({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "Could not stop the session.",
      });
    } finally {
      stopping.update((ids) => {
        const next = new Set(ids);
        next.delete(row.key);
        return next;
      });
      state.refresh();
    }
  };
  return (
    <MarkButton
      view={view}
      sessionId={row.id}
      onAct={stop}
      disabled={!home.available}
      onOpen={onOpen}
    />
  );
}
