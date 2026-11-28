import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import UnsavedChangesDialog from "../components/unsaved-changes-dialog";
import {
  createUnsavedChangesRegistry,
  decideUnsavedChangesRequest,
  type UnsavedChangesRegistry,
} from "../unsaved-changes";

const UnsavedChangesContext = createContext<UnsavedChangesRegistry | null>(
  null,
);

/**
 * Makes nested editors' unsaved state visible to the guard that owns `scope`.
 */
export function UnsavedChangesScope({
  scope,
  children,
}: {
  scope: UnsavedChangesRegistry;
  children: ReactNode;
}) {
  return (
    <UnsavedChangesContext.Provider value={scope}>
      {children}
    </UnsavedChangesContext.Provider>
  );
}

/**
 * Reports an editor's unsaved state to the closest enclosing guarded surface
 * (settings modal, plugin dialog, ...). A no-op outside any scope.
 */
export function useReportUnsavedChanges(hasUnsavedChanges: boolean): void {
  const registry = useContext(UnsavedChangesContext);
  const key = useId();
  useEffect(() => {
    if (!registry) return;
    registry.report(key, hasUnsavedChanges);
    return () => registry.remove(key);
  }, [registry, key, hasUnsavedChanges]);
}

export interface UnsavedChangesLeaveOptions {
  /** Defaults to this surface's own plus nested unsaved changes. */
  hasUnsavedChanges?: boolean;
  /** Ignore the request, as for an in-flight save the caller already blocks. */
  busy?: boolean;
  /** Drops kept drafts before `proceed` runs, after the user chose Discard. */
  discard?: () => void;
  message?: ReactNode;
}

interface PendingLeave {
  proceed: () => void;
  discard?: () => void;
  message?: ReactNode;
}

/**
 * Guards every way of leaving an editing surface. `hasUnsavedChanges` is the
 * surface's own dirty state; editors rendered inside
 * `<UnsavedChangesScope scope={guard.scope}>` add theirs. The combined state
 * is also reported to an enclosing scope, so outer dialogs warn too.
 */
export function useUnsavedChangesGuard(hasUnsavedChanges = false) {
  const scope = useMemo(createUnsavedChangesRegistry, []);
  const hasNestedUnsavedChanges = useSyncExternalStore(
    scope.subscribe,
    scope.hasUnsavedChanges,
    scope.hasUnsavedChanges,
  );
  const combined = hasUnsavedChanges || hasNestedUnsavedChanges;
  useReportUnsavedChanges(combined);
  const [pending, setPending] = useState<PendingLeave | null>(null);

  const requestLeave = (
    proceed: () => void,
    options: UnsavedChangesLeaveOptions = {},
  ) => {
    const decision = decideUnsavedChangesRequest({
      hasUnsavedChanges: options.hasUnsavedChanges ?? combined,
      busy: options.busy,
    });
    if (decision === "proceed") proceed();
    else if (decision === "confirm")
      setPending({
        proceed,
        discard: options.discard,
        message: options.message,
      });
  };
  const cancel = useCallback(() => setPending(null), []);

  const dialog = pending ? (
    <UnsavedChangesDialog
      message={pending.message}
      onKeepEditing={cancel}
      onDiscard={() => {
        setPending(null);
        pending.discard?.();
        pending.proceed();
      }}
    />
  ) : null;

  return {
    hasUnsavedChanges: combined,
    hasNestedUnsavedChanges,
    scope,
    requestLeave,
    cancel,
    confirming: pending !== null,
    dialog,
  };
}
