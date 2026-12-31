import { randomUUID } from "node:crypto";
import { mkdir, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { llmConversationMessages } from "../../llm-messages";
import type { ConversationMessage } from "../../storage";
import { PluginError } from "../errors";
import type { PluginCaller, PluginContext } from "../types";
import { bridgeTarget, homeKind } from "./bridge";
import {
  assignTurns,
  bridgeMessages,
  chatTurnId,
  chatTurns,
  turnsFromMessages,
} from "./bridge-messages";
import type { CodexSessions } from "./codex-sessions";
import type {
  AiComposerOptions,
  AiHome,
  AiSessionRef,
  AiSessionView,
  CoreDeps,
  SessionTurn,
} from "./types";
import { identifier, sanitizeTurns } from "./util";

export interface NativeSession extends AiSessionRef {
  /** Only server plugins' dedicated read-only Codex sessions have this id. */
  ownedId?: string;
}

export interface NativeHistory {
  turns: SessionTurn[];
  messages?: ConversationMessage[];
  agentComposer?: AiSessionView["agentComposer"];
  activeTurnId?: string;
  codexQueue?: import("../../codex-thread-queue").CodexThreadQueueSnapshot;

  running: boolean;
  waiting: boolean;
}

function unavailable(what: string): never {
  throw new PluginError(
    "service-unavailable",
    `${what} is unavailable in this home.`,
  );
}

/** Adapters for assistant-owned sessions. Never accept a native session id from a send request. */
export class AiNative {
  constructor(
    private readonly ctx: PluginContext,
    private readonly deps: CoreDeps,
    private readonly codexSessions: CodexSessions,
  ) {}

  private async destinations(kind: AiHome["kind"]): Promise<AiHome[]> {
    if (kind === "codex")
      return this.deps
        .homes()
        .map(({ id, label, available, unavailableReason }) => ({
          id,
          label,
          kind: "codex" as const,
          available,
          unavailableReason,
        }));
    if (kind === "agent") return this.deps.ai?.agent?.homes() ?? [];
    const providers = await this.deps.llm.providers();
    return providers.map(({ id, label }) => ({
      id: id.startsWith("llm:") ? id : `llm:${id}`,
      label,
      kind: "chat" as const,
      available: true,
      unavailableReason: null,
    }));
  }

  async homes(): Promise<AiHome[]> {
    // An unavailable catalog must not block the other two.
    const results = await Promise.allSettled([
      this.destinations("codex"),
      this.destinations("agent"),
      this.destinations("chat"),
    ]);
    return results.flatMap((result) =>
      result.status === "fulfilled" ? result.value : [],
    );
  }

  async create(
    caller: PluginCaller,
    homeId: string,
    directory: unknown,
    { checkout, agentSelection, permissionKey }: AiComposerOptions = {},
  ): Promise<NativeSession & { setupError?: string }> {
    const kind = homeKind(homeId);
    const home = (await this.destinations(kind)).find(
      (item) => item.id === homeId,
    );
    if (!home)
      throw new PluginError(
        "not-found",
        "The selected AI home no longer exists.",
      );
    if (!home.available)
      throw new PluginError(
        "service-unavailable",
        home.unavailableReason || "The selected AI home is unavailable.",
      );
    if (kind === "chat") {
      if (!this.deps.ai?.chat) unavailable("Chat");
      return { kind, homeId, session: `${homeId}/${randomUUID()}`, cwd: null };
    }
    // A settings or home assistant has no project. Do not start it in the
    // core's storage and locks or in the daemon's working directory.
    const cwd =
      directory == null
        ? join(this.ctx.dataDir, "assistant-workspace")
        : identifier(directory, "cwd", 8192);
    if (directory == null) await mkdir(cwd, { recursive: true, mode: 0o700 });
    if (!isAbsolute(cwd) || !(await stat(cwd).catch(() => null))?.isDirectory())
      throw new PluginError(
        "invalid-input",
        "Choose an existing absolute project directory.",
      );
    if (kind === "agent") {
      const agent = this.deps.ai?.agent ?? unavailable("The agent");
      const created = await agent.create(homeId.slice("agent:".length), cwd, {
        checkout,
        agentSelection,
      });
      return { kind, homeId, ...created };
    }
    if (caller.kind === "plugin") {
      const owned = await this.codexSessions.ensure(caller.pluginId, {
        key: `ai:${randomUUID()}`,
        homeId,
        cwd,
      });
      return {
        kind,
        homeId,
        session: owned.threadId,
        cwd,
        ownedId: owned.sessionId,
      };
    }
    // Interactive threads must run in the target home's normal app-server
    // so its approvals, writer and live events reach the full conversation.
    if (homeId !== this.ctx.home.id)
      throw new PluginError(
        "invalid-input",
        "Open this assistant through the selected Codex home's runtime.",
      );
    const codex = this.deps.ai?.codex ?? unavailable("Codex");
    return {
      kind,
      homeId,
      ...(await codex.create(cwd, { permissionKey, checkout })),
    };
  }

  async read(
    caller: PluginCaller,
    ref: NativeSession,
    includeMessages = false,
  ): Promise<NativeHistory> {
    const target = bridgeTarget(ref.session);
    if (target.kind === "chat") {
      const chat = this.deps.ai?.chat ?? unavailable("Chat");
      const history = await chat.read(target.providerId, target.conversationId);
      const turns = chatTurns(history.turns);
      return {
        turns,
        ...(includeMessages
          ? {
              messages: llmConversationMessages(
                target.conversationId,
                history.turns,
                chatTurnId,
              ),
            }
          : {}),
        running: turns.at(-1)?.status === "inProgress",
        waiting: false,
      };
    }
    if (target.kind === "agent") {
      const agent = this.deps.ai?.agent ?? unavailable("The agent");
      const { messages, running, waiting, composer } = await agent.read(
        ref.session,
        ref.cwd!,
      );
      const turnIds = assignTurns(messages);
      const turns = turnsFromMessages(
        bridgeMessages(messages, turnIds),
        running,
      );
      // An agent can fail after streaming a partial answer. A partial
      // answer must never be accepted as a completed automated decision.
      for (const turn of turns)
        if (turn.status === "completed" && turn.error) turn.status = "failed";
      return {
        turns,
        running,
        waiting,
        ...(includeMessages
          ? {
              agentComposer: composer,
              messages: messages.map((message, index) => ({
                ...message,
                turnId: turnIds[index] ?? undefined,
              })),
            }
          : {}),
      };
    }
    const state =
      caller.kind === "plugin"
        ? (
            await this.codexSessions.get(caller.pluginId, {
              sessionId: ref.ownedId,
            })
          ).session
        : await this.deps.readSession(ref.session);
    if (!state.interactive)
      throw new PluginError(
        "conflict",
        "This Codex session no longer accepts messages.",
      );
    const queue = "queue" in state ? state.queue : undefined;
    // The browser renders the backlog separately and queues behind it.
    // Keep checking it for direct sends and all automated callers. Older
    // servers report an unsupported queue as busy for automation only.
    const queueBlocksSend =
      state.queuedMessages &&
      (caller.kind === "plugin" ||
        (!includeMessages && queue?.supported !== false));
    return {
      turns: sanitizeTurns(state.turns),
      ...(includeMessages && caller.kind === "browser"
        ? {
            codexQueue: queue,
            activeTurnId:
              state.activeTurnId && state.activeTurnId !== "unknown"
                ? state.activeTurnId
                : undefined,
          }
        : {}),
      running:
        !!state.activeTurnId ||
        queueBlocksSend ||
        state.turns.at(-1)?.status === "inProgress",
      waiting: state.pendingInteraction,
    };
  }

  async send(
    caller: PluginCaller,
    ref: NativeSession,
    requestId: string,
    turnIndex: number,
    text: string,
    preset?: string,
    composer?: AiComposerOptions,
  ): Promise<string | null> {
    const target = bridgeTarget(ref.session);
    if (target.kind === "chat") {
      const chat = this.deps.ai?.chat ?? unavailable("Chat");
      await chat.send(
        target.providerId,
        target.conversationId,
        {
          requestId,
          expectedTurns: turnIndex,
          message: text,
          ...(composer?.attachments?.length && {
            images: composer.attachments,
          }),
          ...(composer?.model && { model: composer.model }),
          ...(composer?.effort && { reasoningEffort: composer.effort }),
        },
        preset,
      );
      return chatTurnId(turnIndex);
    }
    if (target.kind === "agent") {
      const agent = this.deps.ai?.agent ?? unavailable("The agent");
      const images = composer?.attachments?.map((url) => ({
        mimeType: url.slice(5, url.indexOf(";")),
        data: url.slice(url.indexOf(",") + 1),
      }));
      await agent.send(ref.session, text, preset, images);
      return null;
    }
    if (caller.kind === "plugin") {
      const result = await this.codexSessions.submit(
        caller.pluginId,
        {
          sessionId: ref.ownedId,
          requestId,
          text,
        },
        preset,
      );
      if (result.phase !== "accepted")
        throw new PluginError(
          "upstream",
          "Codex did not confirm this submission. Check the session before retrying.",
        );
      return result.turnId;
    }
    const codex = this.deps.ai?.codex ?? unavailable("Codex");
    return (await codex.send(ref.session, text, preset, composer)).turnId;
  }

  async forget(caller: PluginCaller, ref: NativeSession) {
    if (caller.kind === "plugin" && ref.ownedId)
      await this.codexSessions.remove(caller.pluginId, {
        sessionId: ref.ownedId,
      });
  }
}
