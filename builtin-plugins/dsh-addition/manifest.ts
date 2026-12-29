import type { BuiltinPluginMeta } from "../types";

export const DSH_ADDITION_PLUGIN_ID = "codex-deck.dsh-addition";

/**
 * DeepSeek harness addition: what the DeepSeek harness agent homes of the
 * Agents built-in miss over ACP. dsh's ACP profile continues a session
 * without sending its earlier messages; this reads them from dsh's own
 * session files, so an earlier session opens with its conversation. Its
 * session list has no titles or times; these come from dsh's own session
 * cache, as dsh's list reads them. dsh groups its models by provider, which
 * Codex Deck's picker does not show; a model several providers serve is
 * named with its provider.
 */
export const dshAdditionPlugin: BuiltinPluginMeta = {
  manifest: {
    id: DSH_ADDITION_PLUGIN_ID,
    uuid: "be6af23b-7b19-4f72-bce3-6956f7cd8296",
    name: "DeepSeek harness addition",
    version: "1.3.0",
    description:
      "Show the earlier messages of DeepSeek harness sessions in agent homes, read from DeepSeek harness's own session files (its ACP profile does not send them), list sessions with the titles and times DeepSeek harness keeps, surface each session's recorded permission preset, and name a model several providers serve with its provider.",
    author: "Codex Deck",
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: false,
  scope: "global",
  dependsOn: ["codex-deck.agents"],
};
