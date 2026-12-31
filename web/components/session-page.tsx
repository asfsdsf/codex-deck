import type { ComponentProps, ReactNode } from "react";
import type { useConversationSearch } from "../app/use-conversation-search";
import {
  ConversationCanvas,
  SessionSearchBar,
  SessionView,
} from "../shell-parts";
import NewSessionCanvas from "./new-session-canvas";

type Search = ReturnType<typeof useConversationSearch>;

export function ConversationSearch({
  search,
  className,
}: {
  search: Search;
  className?: string;
}) {
  if (!search.open) return null;
  const bar = (
    <SessionSearchBar
      query={search.query}
      status={search.status}
      inputRef={search.input}
      onChangeQuery={search.change}
      onClose={search.close}
      onNavigate={search.navigate}
    />
  );
  return className ? <div className={className}>{bar}</div> : bar;
}

interface SessionPageProps extends Omit<
  ComponentProps<typeof ConversationCanvas>,
  "children"
> {
  search: Search;
  draft?: ComponentProps<typeof NewSessionCanvas> | null;
  session?: ComponentProps<typeof SessionView> | null;
  /** A reconnected ACP session can have a new epoch under the same id. */
  sessionKey?: string;
  empty?: ReactNode;
  overlay?: ReactNode;
  log?: { label: string; className: string };
  children: ReactNode;
}

/** One page for workspace and floating conversations. Only the transcript
 * remounts on session changes, so the composer can adopt a draft in place. */
export function SessionPage({
  search,
  draft,
  session,
  sessionKey,
  empty,
  overlay,
  log,
  children,
  ...canvas
}: SessionPageProps) {
  const content = (
    <ConversationCanvas {...canvas}>
      {session ? (
        <SessionView
          key={sessionKey ?? session.sessionId}
          {...session}
          ref={search.view}
          conversationSearchOpen={search.open}
          conversationSearchQuery={search.query}
          conversationSearchTarget={search.target}
          onConversationSearchStatusChange={search.setStatus}
        />
      ) : draft ? (
        <NewSessionCanvas {...draft} />
      ) : (
        empty
      )}
      {overlay}
    </ConversationCanvas>
  );
  return (
    <>
      {log ? (
        <div className={log.className} aria-label={log.label} role="log">
          {content}
        </div>
      ) : (
        content
      )}
      {children}
    </>
  );
}
