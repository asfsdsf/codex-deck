import type { PluginManifest, PluginScope } from "../api/plugins/types";

/** Metadata of a plugin shipped with Codex Deck; safe to import in browsers. */
export interface BuiltinPluginMeta {
  manifest: PluginManifest;
  canDisable: boolean;
  defaultEnabled: boolean;
  /** Whether the plugin has a client module (it registers its contributions). */
  hasClient: boolean;
  /**
   * "global": one configuration, storage and `dataDir` shared by every Codex
   * home (each home can still disable it). Defaults to "home".
   */
  scope?: PluginScope;
  /**
   * Ids of the built-ins this one needs. The catalog turns them into manifest
   * `dependencies` (by UUID) and checks the whole graph: see
   * `builtinDependencyProblems`.
   */
  dependsOn?: readonly string[];
  /**
   * The built-in this one was split out of. Where the user had disabled that
   * one, this one starts disabled too.
   */
  splitFrom?: string;
}
