import type { MessageComposer } from "../shell-parts";
import type { SendAction } from "./session-actions";
import {
  useRef,
  useState,
  type ComponentProps,
  type Ref,
  type ReactNode,
} from "react";
import type { CodexHomeDescriptor } from "@codex-deck/api";
import type { AiComposerOptions, AiSessionView } from "../../plugin-sdk";
import { agentSlashCommands } from "../../builtin-plugins/agents/controls";
import { callAgents } from "../../builtin-plugins/agents/store";
import { useAgentComposer } from "../../builtin-plugins/agents/use-agent-composer";
import { interruptCodexThread } from "../api";
import type {
  ComposerCardHandle,
  ToolbarControl,
} from "../components/composer-card";
import {
  AgentSessionComposer,
  ChatSessionComposer,
} from "../components/session-composer";
import {
  type MessageComposerHandle,
  type MessageComposerSubmitPayload,
} from "../components/message-composer";
import { messageOf } from "./assistant";
import { CodexAssistantComposer } from "./codex-assistant-composer";
import { inputHistoryText } from "./input-assistant";

interface ComposerProps {
  home: CodexHomeDescriptor;
  view?: AiSessionView | null;
  cwd: string | null;
  busy: boolean;
  locked: boolean;
  editingInput: boolean;
  draftBuffer: { current: string };
  draftControls: ToolbarControl[] | null;
  beforeCard?: ReactNode;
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
  beforeCard?: ReactNode;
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
  editingInput,
  draftBuffer,
  draftControls,
  beforeCard,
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
    placeholder: editingInput ? "Describe the text you want…" : undefined,
    draftBuffer,
    embeddedHomeId: home.id,
    draftCwd: !view && home.kind !== "llm" ? (cwd ?? undefined) : undefined,
    sessionId: view?.session ?? null,
    history:
      view?.turns.map(({ userText }) =>
        editingInput ? inputHistoryText(userText) : userText,
      ) ?? [],
    onQueueMessage:
      editingInput || view?.codexQueue?.supported === false
        ? undefined
        : (message) => onSend(message, {}, "queue"),
    onInterruptAndSend: editingInput
      ? undefined
      : (message) => onSend(message, {}, "interrupt"),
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
    beforeCard: (
      <>
        {beforeCard}
        {error && (
          <div role="alert" className="deck-ai-error">
            {error}
          </div>
        )}
      </>
    ),
    onError: setError,
    onSend: (message, options, action) => {
      setError("");
      return onSend(message, options, action);
    },
  };
  return home.kind === "llm" ? (
    <ChatComposer {...props} />
  ) : home.kind === "agent" ? (
    <AgentComposer
      {...props}
      draftControls={draftControls}
      onRefresh={onRefresh}
    />
  ) : (
    <CodexAssistantComposer {...props} cwd={cwd} onJump={onJump} />
  );
}

function ChatComposer({
  home,
  view,
  beforeCard,
  composer,
  onSend,
}: NativeComposerProps) {
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  return (
    <ChatSessionComposer
      beforeCard={beforeCard}
      waitingForReply={!!view?.running}
      input={{
        ...composer,
        onSendMessage: (message) =>
          onSend(message, {
            model: model || undefined,
            effort: effort || undefined,
          }),
      }}
      provider={home}
      model={model}
      effort={effort}
      onModel={setModel}
      onEffort={setEffort}
    />
  );
}

function AgentComposer({
  beforeCard,
  home,
  view,
  composer,
  onSend,
  onError,
  onRefresh,
  draftControls,
}: NativeComposerProps & {
  onRefresh(): void;
  draftControls: ToolbarControl[] | null;
}) {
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
  const controls = draftControls ?? toolbarControls;
  const commands = agentSlashCommands(agent?.commands ?? [], [
    ...controls
      .filter((c) => ["model", "mode"].includes(c.key))
      .map((c) => ({ name: "/" + c.key, description: "Choose " + c.key })),
    ...(plan.available
      ? [{ name: "/plan", description: "Enter Plan mode" }]
      : []),
  ]);
  return (
    <AgentSessionComposer
      beforeCard={beforeCard}
      name={home.label}
      defaultExpanded
      ref={card}
      plan={plan}
      controls={controls}
      meter={meter}
      input={{
        ...composer,
        imageInput: agent?.images ?? true,
        slashCommands: commands.list,
        onRunSlashCommand: async (name, args) => {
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
        },
        onSendMessage: (message) => onSend(message, {}),
      }}
    />
  );
}
