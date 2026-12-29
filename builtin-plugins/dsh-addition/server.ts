import type { PluginDefinition } from "../../api/plugins/types";
import type { AgentExtendOptions, AgentExtension } from "../agents/extensions";
import { AGENTS_PLUGIN_ID } from "../agents/types";
import { readDshHistory } from "./history";
import { dshChoiceLabels } from "./models";
import { describeDshSession } from "./permissions";
import { describeDshSessions } from "./sessions";

/** The part of the `codex-deck.agents` service an addition uses. */
interface AgentsExtensionPoint {
  extend(extension: AgentExtension, options?: AgentExtendOptions): () => void;
}

/**
 * Registers the DeepSeek harness addition with the Agents built-in: reading
 * a resumed session's history from dsh's session files, giving the session
 * list the titles and times dsh keeps in its cache, and naming the models
 * several providers serve by their provider. It stops (and its
 * addition goes) with the plugin; the host restarts it when Agents restarts.
 */
export function dshAdditionServer(): PluginDefinition {
  return {
    inject: [AGENTS_PLUGIN_ID],
    apply(ctx) {
      const agents = ctx.use(
        AGENTS_PLUGIN_ID,
      ) as unknown as AgentsExtensionPoint;
      agents.extend(
        {
          name: "DeepSeek harness addition",
          agentTypes: ["dsh"],
          loadHistory: (request, { signal }) =>
            readDshHistory(request, { signal }),
          describeSessions: (request, { signal }) =>
            describeDshSessions(request, { signal }),
          describeSession: (request, { signal }) =>
            describeDshSession(request, { signal }),
          labelChoices: (option) => dshChoiceLabels(option),
        },
        { signal: ctx.signal },
      );
    },
  };
}
