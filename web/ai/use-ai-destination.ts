import { useCallback, useEffect, useRef, useState } from "react";
import type { CodexHomeDescriptor } from "@codex-deck/api";
import type { PluginClientRegistry } from "../plugin-host/registry";
import {
  assistantKey,
  chooseAiHome,
  messageOf,
  type AiLaunch,
} from "./assistant";

/** Restore the source host's choice before reading a session. Once opened,
 * a catalog refresh or another page must not redirect a draft. */
export function useAiDestination(
  registry: PluginClientRegistry,
  launch: AiLaunch,
  homes: CodexHomeDescriptor[],
  refreshHomes: () => Promise<void>,
) {
  const key = assistantKey(launch);
  const pluginId = launch.pluginId;
  const [stored, setStored] = useState<string | null>();
  const [choice, setChoice] = useState("");
  const [error, setError] = useState("");
  const revision = useRef(0);
  const request = useCallback(
    (homeId?: string) => {
      const version = ++revision.current;
      setError("");
      if (homeId) setChoice(homeId);
      const preference = registry.assistant.destination(key, () =>
        registry.callService<string | null>({
          service: "ai",
          method: "destination",
          pluginId,
          params: { key, homeId },
        }),
      );
      // A second browser may have added the selected home since this page
      // loaded. Resolve the preference and catalog together before falling back.
      void Promise.all([preference, homeId ? undefined : refreshHomes()]).then(
        ([value]) => {
          if (version === revision.current) setStored(value);
        },
        (cause) => {
          if (version === revision.current) setError(messageOf(cause));
        },
      );
    },
    [registry, key, pluginId, refreshHomes],
  );

  useEffect(() => {
    request();
    return () => {
      revision.current++;
    };
  }, [request]);

  const homeId =
    choice ||
    (stored !== undefined
      ? chooseAiHome(homes, stored, launch.defaultHomeId, launch.context.origin)
      : "");
  useEffect(() => {
    if (homeId && !choice) setChoice(homeId);
  }, [homeId, choice]);
  return {
    homeId,
    restoring: stored === undefined,
    error,
    choose: request,
    retry: () => request(choice || undefined),
  };
}
