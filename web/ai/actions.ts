import type { AiAction, Json } from "../../plugin-sdk";
import { createPluginApi } from "../deck-plugins-api";
import type { AiLaunch } from "./assistant";

function checkConfig(value: Json) {
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (
      /^(?:__proto__|constructor|prototype)$|password|secret|token$|api[-_]?key|credential|private[-_]?key/i.test(
        key,
      )
    )
      throw new Error(
        "Keep credentials and reserved fields out of configuration proposals.",
      );
    checkConfig(child);
  }
}

/** Package configuration belongs to the source home, independently of the
 * assistant's destination. Do not put stored configuration or secrets in a prompt. */
function configure(pluginId: string): AiAction {
  return {
    id: "configure",
    label: "Apply settings",
    description:
      "Set top-level plugin configuration fields. args is the object of fields to replace. Omit unrelated settings and credentials. Ask about unknown settings instead of guessing.",
    async run(args, context) {
      if (!Object.keys(args).length)
        throw new Error("No settings were proposed.");
      checkConfig(args);
      const api = createPluginApi(context.homeId);
      const { config } = await api.getConfig(pluginId);
      if (
        config !== null &&
        (typeof config !== "object" || Array.isArray(config))
      )
        throw new Error(
          "This plugin uses a different configuration format. Use its settings page.",
        );
      await api.setConfig(pluginId, { ...config, ...args }, config);
      return "Settings saved.";
    },
  };
}

export function assistantActions(launch: AiLaunch): AiAction[] {
  if (launch.input) return [];
  const actions = [...(launch.actions ?? [])];
  if (
    launch.pluginId &&
    launch.source === "package" &&
    !actions.some((action) => action.id === "configure")
  )
    actions.push(configure(launch.pluginId));
  return actions;
}
