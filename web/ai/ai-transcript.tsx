import type { SessionView } from "../shell-parts";
import { pendingMessages } from "./session-actions";
import { useCallback, useMemo, type ComponentProps } from "react";
import { Check } from "lucide-react";
import type { ConversationMessage } from "@codex-deck/api";
import type { AiAction, AiSessionView } from "../../plugin-sdk";
import type { MessageComposerSubmitPayload } from "../components/message-composer";
import { usePluginRegistry, useReadable } from "../plugin-host/react";
import { readProposal, type AiLaunch, type AiProposal } from "./assistant";
import { readInputMessage } from "./input-assistant";

const empty: ConversationMessage[] = [];

export function useAssistantTranscript({
  view,
  chat,
  outgoing,
  sessionProps,
  launch,
  actions,
}: {
  view?: AiSessionView | null;
  /** The destination is known before the first send returns a session. */
  chat: boolean;
  sessionProps: Partial<ComponentProps<typeof SessionView>>;
  outgoing: MessageComposerSubmitPayload | null;
  launch: AiLaunch;
  actions: AiAction[];
}) {
  const last = view?.turns.at(-1);
  const pending = !!outgoing || view?.running || last?.status === "inProgress";
  const assistant = usePluginRegistry()!.assistant;
  const answers = useReadable(assistant.pendingAnswers);
  const pendingAnswers = useMemo(
    () =>
      answers.filter(
        (answer) =>
          answer.homeId === view?.homeId && answer.session === view.session,
      ),
    [answers, view?.homeId, view?.session],
  );
  const messages = useMemo(
    () => [...pendingAnswers, ...pendingMessages(view, outgoing)],
    [view, outgoing, pendingAnswers],
  );

  const presentMessage = useCallback(
    (message: ConversationMessage) => {
      const body = message.message;
      if (!body) return;
      const inputRequest = launch.input && message.type === "user";
      if (!inputRequest && (!actions.length || message.type !== "assistant"))
        return;
      const content = body.content;
      const block =
        typeof content === "string"
          ? null
          : inputRequest
            ? content.find((item) => item.type === "text")
            : content.at(-1);
      const text =
        typeof content === "string"
          ? content
          : block?.type === "text"
            ? block.text
            : null;
      if (!text) return;
      const withText = (replacement: string): ConversationMessage => ({
        ...message,
        message: {
          ...body,
          content:
            typeof content === "string"
              ? replacement
              : content.map((item) =>
                  item === block ? { ...item, text: replacement } : item,
                ),
        },
      });
      if (inputRequest) {
        const edit = readInputMessage(text);
        if (!edit) return;
        return {
          message: withText(edit.request),
          after: edit.currentText ? (
            <details className="deck-ai-shared-draft">
              <summary>Shared draft</summary>
              <pre>{edit.currentText}</pre>
            </details>
          ) : null,
        };
      }
      // Never turn a tool result, partial answer or commentary into an action.
      if (
        !view ||
        body.phase === "commentary" ||
        message.streaming ||
        !text.includes("```deck-action")
      )
        return;
      const turn = view.turns.find((turn) => turn.id === message.turnId);
      if (
        !turn ||
        turn.status !== "completed" ||
        turn.error ||
        !turn.assistantText.trimEnd().endsWith(text.trimEnd())
      )
        return;
      const proposal = readProposal(text, actions);
      if (!proposal || !readProposal(turn.assistantText, actions)) return;
      return {
        message: withText(proposal.message),
        after: (
          <Review
            proposal={proposal}
            launch={launch}
            id={JSON.stringify([
              view.homeId,
              view.session,
              turn.id,
              proposal.action.id,
            ])}
            active={turn === last && !pending && !view.error}
          />
        ),
      };
    },
    [view, actions, launch, last, pending],
  );

  const session: ComponentProps<typeof SessionView> | null =
    (view && !view.error) || outgoing
      ? {
          sessionId: view?.session ?? "new",
          suppliedMessages:
            view?.kind === "codex" ? undefined : (view?.messages ?? empty),
          projectPath: view?.cwd,
          ...sessionProps,
          onMessageHistoryChange:
            view && pendingAnswers.length
              ? (_, history) => assistant.confirmAnswers(view, history)
              : undefined,
          pendingUserMessages: messages,
          turnActive: !chat && pending,
          presentMessage,
        }
      : null;
  const error =
    !pending &&
    last?.error &&
    !view?.messages?.some(
      (item) => item.turnId === last.id && item.type === "system_error",
    )
      ? last.error.message
      : null;
  return { session, error };
}

function Review({
  proposal,
  launch,
  id,
  active,
}: {
  proposal: AiProposal;
  launch: AiLaunch;
  id: string;
  active: boolean;
}) {
  const assistant = usePluginRegistry()!.assistant;
  const state = useReadable(assistant.reviews).get(id);
  const busy = state?.status === "applying";
  const { action, args } = proposal;
  if (!active && !busy)
    return (
      <details className="deck-ai-review">
        <summary>
          {state?.status === "applied"
            ? state.message
            : "Proposed change · " + action.label}
        </summary>
        <pre>{JSON.stringify(args, null, 2)}</pre>
      </details>
    );
  return (
    <section className="deck-ai-review" aria-label="Review proposed change">
      <strong>{action.label}</strong>
      {action.id === "configure" ? (
        <p>
          {launch.pluginId} ·{" "}
          {launch.pluginScope === "global"
            ? "All homes"
            : launch.context.homeId}
        </p>
      ) : null}
      {action.id === "create-file" &&
      Object.keys(args).length === 2 &&
      typeof args.path === "string" &&
      typeof args.content === "string" ? (
        <figure>
          <p>{launch.context.cwd}</p>
          <figcaption>{args.path}</figcaption>
          <pre>{args.content || "(empty file)"}</pre>
        </figure>
      ) : (
        <pre>{JSON.stringify(args, null, 2)}</pre>
      )}
      {state?.status === "failed" && (
        <p role="alert" className="deck-ai-error">
          {state.message}
        </p>
      )}
      {state?.status === "applied" ? (
        <p role="status">
          <Check size={14} />
          {state.message}
        </p>
      ) : (
        <button
          type="button"
          disabled={busy}
          className="deck-ai-primary"
          onClick={() => void assistant.apply(id, proposal, launch)}
        >
          {busy ? "Applying…" : action.label}
        </button>
      )}
    </section>
  );
}
