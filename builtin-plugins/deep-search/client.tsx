import type { SessionSearchSnippet } from "@codex-deck/api";
import type { ClientModule, SlotProps } from "../../plugin-sdk";
import { requestJson } from "../../web/transport";
import { DEEP_SEARCH_PLUGIN_ID } from "./manifest";
import { createSnippetLoader, SearchResults } from "./search-results";

/**
 * Under each session a deep search found, the messages that match, each
 * opening the conversation at that message.
 */
const client: ClientModule = {
  apply(ctx) {
    const loader = createSnippetLoader((query, includeAttached, ids, signal) =>
      requestJson<Record<string, SessionSearchSnippet[]>>(
        `/api/plugins/${DEEP_SEARCH_PLUGIN_ID}/routes/snippets`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query, ids, includeAttached }),
          signal,
        },
      ),
    );
    void ctx.effect(() => () => loader.dispose());

    function MatchingMessages(props: SlotProps<"session-list.search-result">) {
      return <SearchResults {...props} loader={loader} />;
    }

    ctx.slots.register("session-list.search-result", {
      id: "messages",
      title: "Matching messages",
      component: MatchingMessages,
    });
  },
};

export default client;
