import { useCallback, useEffect, useRef, useState } from "react";
import type { HomeActivityResponse } from "@codex-deck/api";
import {
  HOME_ACTIVITY_CHANGED,
  HOME_ACTIVITY_PATH,
} from "../../api/home-activity";
import { onAgentActivity } from "../../builtin-plugins/agents/store";
import { activityForHome } from "../home-activity";
import { requestJson, subscribePluginEvents } from "../transport";
import { createWakeablePollingSubscription } from "../transport/shared";

/** One snapshot for the entire picker, including homes a page hasn't visited. */
export function useHomeActivity(
  homeId: string,
  scope: string,
  enabled: boolean,
  remote: boolean,
  includeRunningDetails: boolean,
) {
  const [snapshot, setSnapshot] = useState<{
    scope: string;
    activity: HomeActivityResponse["activity"] | null;
  } | null>(null);
  const wake = useRef<() => void>(() => {});
  const refresh = useCallback(() => wake.current(), []);

  useEffect(() => {
    if (!enabled) return;
    const abort = new AbortController();
    let previous: HomeActivityResponse["activity"] | undefined;
    let soon: ReturnType<typeof setTimeout> | undefined;
    const poll = createWakeablePollingSubscription(
      async () => {
        try {
          const { activity } = await requestJson<HomeActivityResponse>(
            includeRunningDetails
              ? HOME_ACTIVITY_PATH + "?details=running"
              : HOME_ACTIVITY_PATH,
            { signal: abort.signal },
          );
          if (abort.signal.aborted) return;
          if (!activity?.main) throw new Error("Missing home activity");
          // Keep the current session list stable when another home changes.
          let changed =
            !previous ||
            Object.keys(previous).length !== Object.keys(activity).length;
          for (const [id, summary] of Object.entries(activity)) {
            const last = activityForHome(previous, id);
            if (last && JSON.stringify(last) === JSON.stringify(summary))
              activity[id] = last;
            else changed = true;
          }
          if (changed) setSnapshot({ scope, activity });
          previous = activity;
          if (
            remote &&
            ["starting", "opening"].includes(
              activityForHome(activity, homeId)?.state ?? "",
            )
          ) {
            clearTimeout(soon);
            soon = setTimeout(refresh, 800);
          }
        } catch {
          if (abort.signal.aborted) return;
          previous = undefined;
          setSnapshot({ scope, activity: null });
          clearTimeout(soon);
          soon = setTimeout(refresh, 3000);
        }
      },
      remote ? 3000 : 30_000,
    );
    wake.current = poll.wake;
    let cursor: string | undefined;
    const unsubscribe = remote
      ? onAgentActivity((id) => {
          if (homeId !== "agent:" + id) return;
          clearTimeout(soon);
          soon = setTimeout(refresh, 250);
        })
      : subscribePluginEvents({
          homeId,
          since: () => cursor,
          onBatch(batch) {
            const first = !cursor;
            cursor = batch.cursor;
            // Cover changes between the first HTTP read and opening the stream.
            if (
              first ||
              batch.reset ||
              batch.events.some((event) => event.name === HOME_ACTIVITY_CHANGED)
            )
              poll.wake();
          },
        });
    return () => {
      wake.current = () => {};
      abort.abort();
      clearTimeout(soon);
      poll.unsubscribe();
      unsubscribe();
    };
  }, [enabled, homeId, scope, remote, refresh, includeRunningDetails]);

  return {
    activity: snapshot?.scope === scope ? snapshot.activity : undefined,
    refresh,
  };
}
