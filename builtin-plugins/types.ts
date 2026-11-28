import type { PluginManifest } from "../api/plugins/types";

/** Metadata of a plugin shipped with Codex Deck; safe to import in browsers. */
export interface BuiltinPluginMeta {
  manifest: PluginManifest;
  canDisable: boolean;
  defaultEnabled: boolean;
  /** Whether the plugin has a client module (it registers its contributions). */
  hasClient: boolean;
}
