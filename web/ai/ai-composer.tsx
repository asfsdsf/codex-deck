import { MessageComposer } from "../shell-parts";
import type { SendAction } from "./session-actions";
import { useRef, useState, type ComponentProps, type Ref } from "react";
import type { CodexHomeDescriptor } from "@codex-deck/api";
import type { AiComposerOptions, AiSessionView } from "../../plugin-sdk";
import { agentSlashCommands } from "../../builtin-plugins/agents/controls";
import { callAgents } from "../../builtin-plugins/agents/store";
import { useAgentComposer } from "../../builtin-plugins/agents/use-agent-composer";
import { interruptCodexThread } from "../api";
import {
  ComposerCard,
  type ComposerCardHandle,
} from "../components/composer-card";
import {
  LlmComposerToolbar,
  LlmReplyStatus,
} from "../components/llm-composer-toolbar";
import {
  type MessageComposerHandle,
  type MessageComposerSubmitPayload,
} from "../components/message-composer";
import { messageOf } from "./assistant";
import { CodexAssistantComposer } from "./codex-assistant-composer";

interface ComposerProps {
  home: CodexHomeDescriptor;
  view?: AiSessionView | null;
  cwd: string | null;
  busy: boolean;
  locked: boolean;
  draftBuffer: { current: string };
  input: Ref<MessageComposerHandle>;
  onSend(
    message: MessageComposerSubmitPayload,
    options: AiComposerOptions,
    action?: SendAction,
  ): Promise<boolean>;
  onRefresh(): void;
  onJump(): void;
}

export interface NativeComposerProps {
  home: CodexHomeDescriptor;
  view?: AiSessionView | null;
  composer: Omit<
    ComponentProps<typeof MessageComposer>,
    "onSendMessage" | "slashCommands"
  >;
  onSend: ComposerProps["onSend"];
  onError(message: string): void;
}

export function AiComposer({
  home,
  view,
  cwd,
  busy,
  locked,
  draftBuffer,
  input,
  onSend,
  onRefresh,
  onJump,
}: ComposerProps) {
  const [boxHeight, setBoxHeight] = useState(48);
  const [error, setError] = useState("");
  const [stopping, setStopping] = useState(false);
  const stop = async () => {
    if (!view || stopping || !view.running) return;
    setStopping(true);
    setError("");
    try {
      if (view.kind === "codex")
        await interruptCodexThread(view.session, home.id);
      if (view.kind === "agent")
        await callAgents("cancel", { key: view.session });
      onRefresh();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setStopping(false);
    }
  };
  const composer: NativeComposerProps["composer"] = {
    ref: input,
    inputLabel: "Message assistant",
    draftBuffer,
    embeddedHomeId: home.id,
    sessionId: view?.session ?? null,
    history: view?.turns.map((turn) => turn.userText) ?? [],
    onQueueMessage:
      view?.codexQueue?.supported === false
        ? undefined
        : (message) => onSend(message, {}, "queue"),
    onInterruptAndSend: (message) => onSend(message, {}, "interrupt"),
    isGeneratingForSelectedSession: !!view?.running && home.kind !== "llm",
    isSendingLocked: locked,
    sendingMessage: busy,
    stoppingTurn: stopping,
    onStopConversation: stop,
    messageBoxHeight: boxHeight,
    onResizeMessageBoxStart: (event) => {
      if (!event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      const { currentTarget: handle, clientY, pointerId } = event;
      const height =
        handle.parentElement?.querySelector("textarea")?.clientHeight ??
        boxHeight;
      const max =
        (handle.closest(".deck-ai-window")?.clientHeight ?? 600) * 0.32;
      handle.setPointerCapture(pointerId);
      handle.onpointermove = (move) => {
        if (move.pointerId !== pointerId) return;
        setBoxHeight(
          Math.max(36, Math.min(max, height + clientY - move.clientY)),
        );
      };
      handle.onlostpointercapture = () => {
        handle.onpointermove = null;
        handle.onlostpointercapture = null;
      };
    },
  };
  const props: NativeComposerProps = {
    home,
    view,
    composer,
    onError: setError,
    onSend: (message, options, action) => {
      setError("");
      return onSend(message, options, action);
    },
  };
  return (
    <>
      {error && (
        <div role="alert" className="deck-ai-error">
          {error}
        </div>
      )}
      {view?.kind === "chat" && view.running && <LlmReplyStatus />}
      <div className="composer-card relative mx-auto w-full max-w-(--app-conversation-max-width)">
        {home.kind === "llm" ? (
          <ChatComposer {...props} />
        ) : home.kind === "agent" ? (
          <AgentComposer {...props} onRefresh={onRefresh} />
        ) : (
          <CodexAssistantComposer {...props} cwd={cwd} onJump={onJump} />
        )}
      </div>
    </>
  );
}

function ChatComposer({ home, composer, onSend }: NativeComposerProps) {
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  return (
    <>
      <MessageComposer
        {...composer}
        sessionId={null}
        providerChat
        slashCommands={[]}
        onSendMessage={(message) =>
          onSend(message, {
            model: model || undefined,
            effort: effort || undefined,
          })
        }
      />
      <LlmComposerToolbar
        provider={home}
        model={model}
        effort={effort}
        onModel={setModel}
        onEffort={setEffort}
        disabled={composer.sendingMessage}
      />
    </>
  );
}

function AgentComposer({
  home,
  view,
  composer,
  onSend,
  onError,
  onRefresh,
}: NativeComposerProps & { onRefresh(): void }) {
  const card = useRef<ComposerCardHandle>(null);
  const agent = view?.agentComposer ?? null;
  const change = async (method: string, params: Record<string, unknown>) => {
    if (!agent) return;
    onError("");
    try {
      await callAgents(method, { key: agent.key, ...params });
      onRefresh();
    } catch (cause) {
      onError(messageOf(cause));
    }
  };
  const { plan, toolbarControls, meter, enterPlan } = useAgentComposer(agent, {
    setMode: (modeId) => change("setMode", { modeId }),
    setConfigOption: (configId, value) =>
      change("setConfigOption", { configId, value }),
    setAutoApprove: (on) => change("setAutoApprove", { on }),
    setModel: (modelId) => change("setModel", { modelId }),
  });
  const commands = agentSlashCommands(agent?.commands ?? [], [
    ...toolbarControls
      .filter((c) => ["model", "mode"].includes(c.key))
      .map((c) => ({ name: "/" + c.key, description: "Choose " + c.key })),
    ...(plan.available
      ? [{ name: "/plan", description: "Enter Plan mode" }]
      : []),
  ]);
  return (
    <ComposerCard
      defaultExpanded
      ref={card}
      plan={plan}
      controls={toolbarControls}
      meter={meter}
      renderComposer={(layout) => (
        <MessageComposer
          {...composer}
          {...layout}
          skillSelector={false}
          // The first prompt creates the agent session. The runtime checks
          // image support once it has the agent's initialization response.
          imageInput={agent?.images ?? true}
          placeholder={"Ask " + home.label + " anything..."}
          slashCommands={commands.list}
          onRunSlashCommand={async (name, args) => {
            if (commands.agent.has(name))
              return onSend(
                { text: [name, args].filter(Boolean).join(" "), images: [] },
                {},
              );
            if (name === "/plan") {
              enterPlan();
              return true;
            }
            return card.current?.openControl(name.slice(1)) ?? false;
          }}
          onSendMessage={(message) => onSend(message, {})}
        />
      )}
    />
  );
}
