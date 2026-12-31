import { useCallback } from "react";
import { getSessionBranches } from "../api";
import { useNativeSnapshot } from "./use-native-snapshot";
import {
  resolveSessionCheckout,
  type NewSessionDraft,
} from "../new-session-checkout";

export function useNewSessionCheckout(
  draft: NewSessionDraft | null,
  homeId: string,
) {
  const cwd = draft?.cwd;
  const load = useCallback(async () => {
    if (!cwd) return null;
    try {
      return {
        cwd,
        homeId,
        repo: await getSessionBranches(cwd, homeId),
        error: "",
      };
    } catch (reason) {
      return {
        cwd,
        homeId,
        repo: null,
        error: reason instanceof Error ? reason.message : String(reason),
      };
    }
  }, [cwd, homeId]);
  const { data, loading, refresh } = useNativeSnapshot("worktrees", null, load);
  // Never display another project's branches during a path or home change.
  const snapshot =
    data && data.cwd === cwd && data.homeId === homeId ? data : null;
  const repository = snapshot?.repo ?? null;
  const selection = draft ? resolveSessionCheckout(draft, repository) : {};
  return {
    repository,
    refresh,
    loading: !!cwd && (!snapshot || loading),
    loadError: snapshot?.error,
    ...selection,
  };
}
