import type { ComponentProps, ReactNode } from "react";
import { CodexComposerCard, MessageComposer } from "../shell-parts";
import { ComposerCard } from "./composer-card";
import { LlmComposerToolbar, LlmReplyStatus } from "./llm-composer-toolbar";
import { composerShellClass } from "./message-composer";

type Input = ComponentProps<typeof MessageComposer>;

export function ComposerFooter({
  beforeCard,
  waitingForReply,
  children,
}: {
  beforeCard?: ReactNode;
  waitingForReply?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={composerShellClass}>
      {waitingForReply && <LlmReplyStatus />}
      {beforeCard}
      <div className="composer-card relative mx-auto w-full max-w-(--app-conversation-max-width)">
        {children}
      </div>
    </div>
  );
}

export function CodexSessionComposer({
  input,
  ...card
}: Omit<
  ComponentProps<typeof CodexComposerCard>,
  "renderComposer" | "sessionId"
> & {
  input: Input;
}) {
  return (
    <CodexComposerCard
      {...card}
      sessionId={input.sessionId}
      renderComposer={(layout) => <MessageComposer {...input} {...layout} />}
    />
  );
}

export function AgentSessionComposer({
  name,
  input,
  ...card
}: Omit<ComponentProps<typeof ComposerCard>, "renderComposer" | "sessionId"> & {
  name: string;
  input: Input;
}) {
  return (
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
  );
}

export function ChatSessionComposer({
  input,
  inputKey,
  ...toolbar
}: Omit<ComponentProps<typeof LlmComposerToolbar>, "disabled"> & {
  input: Omit<Input, "sessionId" | "slashCommands">;
  inputKey?: string;
}) {
  return (
    <>
      <MessageComposer
        key={inputKey}
        {...input}
        providerChat
        sessionId={null}
        slashCommands={[]}
      />
      <LlmComposerToolbar {...toolbar} disabled={input.sendingMessage} />
    </>
  );
}
