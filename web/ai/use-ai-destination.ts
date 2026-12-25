import { useCallback, useEffect, useRef, useState } from "react";
import type { CodexHomeDescriptor } from "@codex-deck/api";
import type { PluginClientRegistry } from "../plugin-host/registry";
import {
  assistantKey,
  chooseAiHome,
  messageOf,
  type AiLaunch,
} from "./assistant";

/**
 * Whether resolving the assistant's destination still needs a fresh home
 * catalog before picking a home (for example, a second browser saved a newly
 * added provider/agent that is not yet in this page's catalog).
 */
export function needsCatalogRefreshForDestination(
  homes: readonly { id: string; available: boolean }[],
  stored: string | null,
  defaultHomeId?: string,
  origin?: string,
): boolean {
  if (stored) {
    return !homes.some((home) => home.id === stored && home.available);
  }
  if (
    defaultHomeId &&
    !homes.some((home) => home.id === defaultHomeId && home.available)
  ) {
    return true;
  }
  return chooseAiHome(homes, stored, defaultHomeId, origin) === "";
}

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
  const homesRef = useRef(homes);
  homesRef.current = homes;
  const defaultHomeId = launch.defaultHomeId;
  const origin = launch.context.origin;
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
      // Kick off a catalog refresh in parallel, but only block restoring on it
      // when the resolved destination is not already available in the current
      // catalog (e.g. a newly added home from another browser).
      const catalog = homeId ? undefined : refreshHomes().catch(() => {});
      void (async () => {
        try {
          const value = await preference;
          if (
            catalog &&
            needsCatalogRefreshForDestination(
              homesRef.current,
              value,
              defaultHomeId,
              origin,
            )
          ) {
            await catalog;
          }
          if (version === revision.current) setStored(value);
        } catch (cause) {
          if (version === revision.current) setError(messageOf(cause));
        }
      })();
    },
    [registry, key, pluginId, refreshHomes, defaultHomeId, origin],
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
  const remember = useCallback(
    (id: string) => {
      if (!id || stored === id) return;
      setStored(id);
      void registry.assistant
        .destination(key, () =>
          registry.callService<string | null>({
            service: "ai",
            method: "destination",
            pluginId,
            params: { key, homeId: id },
          }),
        )
        .catch(() => {});
    },
    [registry, key, pluginId, stored],
  );
  return {
    homeId,
    restoring: stored === undefined,
    error,
    choose: request,
    remember,
    retry: () => request(choice || undefined),
  };
}
