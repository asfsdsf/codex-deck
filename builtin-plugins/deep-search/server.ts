import { isVisibleConversationMessage } from "../../api/conversation-pagination";
import {
  getConversation,
  getSessions,
  type ConversationMessage,
  type SessionSearchSnippet,
} from "../../api/storage";
import type { PluginDefinition } from "../../api/plugins/types";
import { normalizeConversationSearchQuery } from "../../web/conversation-search";
import { buildConversationSearchUnits } from "../../web/conversation-search-units";

/** Use the same visible text, moderation rules and offsets as find in chat. */
export function searchSnippets(
  messages: ConversationMessage[],
  query: string,
): SessionSearchSnippet[] {
  const needle = normalizeConversationSearchQuery(query);
  if (!needle) return [];
  const snippets: SessionSearchSnippet[] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (!isVisibleConversationMessage(message)) continue;
    const messageNumber = message.messageNumber ?? i + 1;
    const units = buildConversationSearchUnits([
      { message, messageNumber, entryKey: String(messageNumber), page: 1 },
    ]);
    for (const unit of units) {
      const offset = unit.foldedText.indexOf(needle);
      if (offset < 0) continue;
      const start = Math.max(0, offset - 36);
      const end = offset + needle.length;
      snippets.push({
        messageNumber,
        blockIndex: unit.blockIndex,
        before: (start ? "…" : "") + unit.text.slice(start, offset),
        match: unit.text.slice(offset, end),
        after:
          unit.text.slice(end, end + 65) +
          (end + 65 < unit.text.length ? "…" : ""),
      });
      if (snippets.length === 3) return snippets;
      break;
    }
  }
  return snippets;
}

/**
 * The Deep search built-in's server half, mounted at
 * /api/plugins/codex-deck.deep-search/routes: the matching messages of the
 * sessions a deep search found. Only the rows in view are parsed, in small
 * batches, after the session list's file search.
 */
export const deepSearchServer: PluginDefinition = {
  apply(ctx) {
    ctx.routes.post("/snippets", async (c) => {
      const input = await c.req
        .json<{ query?: string; ids?: string[]; includeAttached?: boolean }>()
        .catch(() => null);
      const query = typeof input?.query === "string" ? input.query.trim() : "";
      const ids = input?.ids;
      if (
        !query ||
        query.length > 500 ||
        !Array.isArray(ids) ||
        !ids.length ||
        ids.length > 8 ||
        ids.some((id) => typeof id !== "string")
      ) {
        return c.json(
          { error: "Provide a search term and up to eight sessions." },
          400,
        );
      }
      const wanted = new Set(ids);
      const results: Record<string, SessionSearchSnippet[]> =
        Object.create(null);
      for (const session of await getSessions()) {
        if (
          !wanted.has(session.id) ||
          (session.origin?.attached && input?.includeAttached !== true)
        )
          continue;
        if (c.req.raw.signal.aborted || ctx.signal.aborted) break;
        results[session.id] = searchSnippets(
          await getConversation(session.id),
          query,
        );
      }
      return c.json(results);
    });
  },
};
