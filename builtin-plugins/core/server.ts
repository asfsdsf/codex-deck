import { CORE_PLUGIN_ID, createCorePlugin } from "../../api/plugins/core";
import type { CoreCodexHome, CoreDeps } from "../../api/plugins/core/types";
import type { BuiltinPlugin } from "../../api/plugins/host";

export const coreManifest = {
  id: CORE_PLUGIN_ID,
  uuid: "94f6a788-6aa0-48b3-9bf8-5743a4b99c8b",
  name: "Core",
  version: "1.0.0",
  description:
    "AI assistants for chat providers, agent homes and Codex homes, session state, guarded submissions, plugin-owned Codex sessions and the Codex app-server.",
  author: "Codex Deck",
};

/** The required built-in that provides the core services to every plugin. */
export function coreBuiltin<H extends CoreCodexHome>(
  deps: CoreDeps<H>,
): BuiltinPlugin {
  return {
    manifest: coreManifest,
    definition: createCorePlugin(deps),
    canDisable: false,
    defaultEnabled: true,
    hasClient: false,
  };
}
