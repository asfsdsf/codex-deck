import type { ComponentProps, ReactNode } from "react";
import { CodexComposerCard, MessageComposer } from "../shell-parts";
import { ComposerCard } from "./composer-card";
import { LlmComposerToolbar, LlmReplyStatus } from "./llm-composer-toolbar";
import { composerShellClass } from "./message-composer";

type Input = ComponentProps<typeof MessageComposer>;

interface FooterProps {
  beforeCard?: ReactNode;
  children: ReactNode;
}

/** Each destination owns its complete footer in both the workspace and
 * assistant. Hosts supply state, callbacks and optional notices. */
function ComposerFooter({ beforeCard, children }: FooterProps) {
  return (
    <div className={composerShellClass}>
      {beforeCard}
      <div className="composer-card relative mx-auto w-full max-w-(--app-conversation-max-width)">
        {children}
      </div>
    </div>
  );
}

export function CodexSessionComposer({
  input,
  beforeCard,
  notices,
  ...card
}: Omit<
  ComponentProps<typeof CodexComposerCard>,
  "renderComposer" | "sessionId"
> & {
  input: Input;
  beforeCard?: ReactNode;
  notices?: ReactNode;
}) {
  return (
    <ComposerFooter beforeCard={beforeCard}>
      {notices}
      <CodexComposerCard
        {...card}
        sessionId={input.sessionId}
        renderComposer={(layout) => <MessageComposer {...input} {...layout} />}
      />
    </ComposerFooter>
  );
}

export function AgentSessionComposer({
  name,
  input,
  beforeCard,
  ...card
}: Omit<ComponentProps<typeof ComposerCard>, "renderComposer" | "sessionId"> & {
  name: string;
  input: Input;
  beforeCard?: ReactNode;
}) {
  return (
    <ComposerFooter beforeCard={beforeCard}>
      <ComposerCard
        {...card}
        sessionId={input.sessionId}
        renderComposer={(layout) => (
          <MessageComposer
            {...input}
            {...layout}
            skillSelector={false}
            placeholder={`Ask ${name} anything...`}
          />
        )}
      />
    </ComposerFooter>
  );
}

export function ChatSessionComposer({
  input,
  inputKey,
  waitingForReply,
  beforeCard,
  ...toolbar
}: Omit<ComponentProps<typeof LlmComposerToolbar>, "disabled"> & {
  input: Omit<Input, "slashCommands">;
  inputKey?: string;
  waitingForReply: boolean;
  beforeCard?: ReactNode;
}) {
  return (
    <ComposerFooter
      beforeCard={
        <>
          {waitingForReply && <LlmReplyStatus />}
          {beforeCard}
        </>
      }
    >
      <MessageComposer
        key={inputKey}
        {...input}
        providerChat
        slashCommands={[]}
      />
      <LlmComposerToolbar {...toolbar} disabled={input.sendingMessage} />
    </ComposerFooter>
  );
}
