/**
 * Renders one plugin UI piece: a React component directly, or a mountable
 * into its own element. Each piece gets an error boundary, unsaved-changes
 * reporting through `setDirty`, and optionally an open shadow root that
 * mirrors the app's `data-theme`.
 */
import {
  Component,
  createElement,
  Fragment,
  Suspense,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ErrorInfo,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type {
  Mountable,
  MountHandle,
  UiIsolation,
  UiPiece,
} from "../../plugin-sdk";
import { useReportUnsavedChanges } from "../hooks/use-unsaved-changes";
import { useResolvedTheme } from "../hooks/use-resolved-theme";
import { errorMessage } from "./context";
import { PluginCtxProvider, usePluginRegistry } from "./react";

/** Props the host passes; PluginMount supplies (and chains) `setDirty`. */
export type MountInputProps<P> = P extends {
  setDirty(dirty: boolean): void;
}
  ? Omit<P, "setDirty"> & { setDirty?: (dirty: boolean) => void }
  : P;

export interface PluginMountProps<P> {
  piece: UiPiece<P>;
  props: MountInputProps<P>;
  isolation?: UiIsolation;
  /** Owner of the piece; gives it `usePluginCtx()` and error labels. */
  pluginId?: string;
  className?: string;
  /** Shown while a lazy React piece loads. */
  fallback?: ReactNode;
  /** Rendered instead of the error card when the piece fails. */
  errorFallback?: ReactNode;
  onError?(error: unknown): void;
}

export function shallowEqualProps(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (
    typeof a !== "object" ||
    a === null ||
    typeof b !== "object" ||
    b === null
  ) {
    return false;
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (
      !Object.prototype.hasOwnProperty.call(right, key) ||
      !Object.is(left[key], right[key])
    ) {
      return false;
    }
  }
  return true;
}

export function isMountable<P>(piece: UiPiece<P>): piece is Mountable<P> {
  return (
    typeof piece === "object" &&
    piece !== null &&
    typeof (piece as Mountable<P>).mount === "function"
  );
}

function toHandle<P>(result: unknown): MountHandle<P> {
  if (typeof result === "function") return { dispose: result as () => void };
  if (
    result &&
    typeof result === "object" &&
    typeof (result as MountHandle<P>).dispose === "function"
  )
    return result as MountHandle<P>;
  throw new TypeError("mount() must return a dispose function or { dispose }.");
}

interface BoundaryProps {
  pluginId?: string;
  resetKey: unknown;
  errorFallback?: ReactNode;
  onError?(error: unknown): void;
  children: ReactNode;
}

interface BoundaryState {
  failed: boolean;
  error: unknown;
  resetKey: unknown;
  attempt: number;
}

class PluginErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = {
    failed: false,
    error: null,
    resetKey: this.props.resetKey,
    attempt: 0,
  };

  static getDerivedStateFromError(error: unknown): Partial<BoundaryState> {
    return { failed: true, error };
  }

  static getDerivedStateFromProps(
    props: BoundaryProps,
    state: BoundaryState,
  ): Partial<BoundaryState> | null {
    return props.resetKey === state.resetKey
      ? null
      : { failed: false, error: null, resetKey: props.resetKey };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error(
      `Plugin UI${this.props.pluginId ? ` of ${this.props.pluginId}` : ""} failed:`,
      error,
      info.componentStack,
    );
    this.props.onError?.(error);
  }

  render(): ReactNode {
    // A new attempt remounts the piece.
    if (!this.state.failed)
      return (
        <Fragment key={this.state.attempt}>{this.props.children}</Fragment>
      );
    if (this.props.errorFallback !== undefined) return this.props.errorFallback;
    return (
      <div
        role="alert"
        className="flex flex-wrap items-start justify-between gap-2 rounded-[var(--deck-radius)] border border-[color-mix(in_srgb,var(--deck-danger)_40%,transparent)] bg-[color-mix(in_srgb,var(--deck-danger)_8%,transparent)] p-3 text-sm text-[var(--deck-danger)]"
      >
        <p className="min-w-0 flex-1 break-words">
          {this.props.pluginId
            ? `${this.props.pluginId} could not render: `
            : "This plugin could not render: "}
          {errorMessage(this.state.error)}
        </p>
        <button
          type="button"
          className="min-h-8 rounded-[var(--deck-radius)] border border-[var(--deck-border)] px-2 py-1 text-xs text-[var(--deck-fg)] hover:bg-[var(--deck-surface-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--deck-accent)]"
          onClick={() =>
            this.setState((state) => ({
              failed: false,
              error: null,
              attempt: state.attempt + 1,
            }))
          }
        >
          Try again
        </button>
      </div>
    );
  }
}

function PluginLoading() {
  return (
    <p role="status" className="p-3 text-sm text-[var(--deck-fg-muted)]">
      Loading plugin…
    </p>
  );
}

export function PluginMount<P>({
  piece,
  props,
  isolation = "none",
  pluginId,
  className,
  fallback,
  errorFallback,
  onError,
}: PluginMountProps<P>) {
  const registry = usePluginRegistry();
  const ctx = pluginId && registry ? registry.contextOf(pluginId) : null;
  return (
    <PluginCtxProvider ctx={ctx}>
      <PluginErrorBoundary
        pluginId={pluginId}
        resetKey={piece}
        errorFallback={errorFallback}
        onError={onError}
      >
        <MountBody
          piece={piece}
          props={props}
          isolation={isolation}
          className={className}
          fallback={fallback ?? <PluginLoading />}
        />
      </PluginErrorBoundary>
    </PluginCtxProvider>
  );
}

function MountBody<P>({
  piece,
  props,
  isolation,
  className,
  fallback,
}: {
  piece: UiPiece<P>;
  props: MountInputProps<P>;
  isolation: UiIsolation;
  className?: string;
  fallback: ReactNode;
}) {
  const [dirty, setDirtyState] = useState(false);
  useReportUnsavedChanges(dirty);
  const outer = (props as { setDirty?: (dirty: boolean) => void }).setDirty;
  const outerRef = useRef(outer);
  outerRef.current = outer;
  const setDirty = useCallback((value: boolean) => {
    setDirtyState(Boolean(value));
    outerRef.current?.(Boolean(value));
  }, []);
  const outerClose = (props as { close?: unknown }).close;
  const hasClose = typeof outerClose === "function";
  const closeRef = useRef(outerClose);
  closeRef.current = outerClose;
  const stableClose = useCallback((...args: unknown[]) => {
    return (closeRef.current as ((...a: unknown[]) => unknown) | undefined)?.(
      ...args,
    );
  }, []);
  const prevMergedRef = useRef<P | null>(null);
  const merged = useMemo(() => {
    const next = (hasClose
      ? { ...props, close: stableClose, setDirty }
      : { ...props, setDirty }) as unknown as P;
    if (
      prevMergedRef.current !== null &&
      shallowEqualProps(prevMergedRef.current, next)
    ) {
      return prevMergedRef.current;
    }
    prevMergedRef.current = next;
    return next;
  }, [props, hasClose, stableClose, setDirty]);

  const render = (target: HTMLElement | null) =>
    isMountable(piece) ? (
      <MountableHost
        piece={piece}
        props={merged}
        target={target}
        className={className}
      />
    ) : (
      <Suspense fallback={fallback}>
        {createElement(
          piece as ComponentType<Record<string, unknown>>,
          merged as Record<string, unknown>,
        )}
      </Suspense>
    );

  if (isolation === "shadow")
    return (
      <ShadowHost className={className}>
        {(container) =>
          isMountable(piece)
            ? render(container)
            : createPortal(render(null), container)
        }
      </ShadowHost>
    );
  if (isMountable(piece)) return render(null);
  return className ? (
    <div className={className}>{render(null)}</div>
  ) : (
    render(null)
  );
}

function MountableHost<P>({
  piece,
  props,
  target,
  className,
}: {
  piece: Mountable<P>;
  props: P;
  target: HTMLElement | null;
  className?: string;
}) {
  const ownRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<MountHandle<P> | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const mountedPropsRef = useRef<P | null>(null);
  const [error, setError] = useState<{ value: unknown } | null>(null);

  useLayoutEffect(() => {
    const element = target ?? ownRef.current;
    if (!element) return;
    let handle: MountHandle<P>;
    try {
      handle = toHandle<P>(piece.mount(element, propsRef.current));
    } catch (value) {
      setError({ value });
      return;
    }
    handleRef.current = handle;
    mountedPropsRef.current = propsRef.current;
    return () => {
      handleRef.current = null;
      try {
        handle.dispose();
      } catch (value) {
        console.error("Plugin UI dispose failed:", value);
      }
    };
  }, [piece, target]);

  useLayoutEffect(() => {
    const handle = handleRef.current;
    if (!handle || shallowEqualProps(mountedPropsRef.current, props)) return;
    mountedPropsRef.current = props;
    try {
      handle.update?.(props);
    } catch (value) {
      setError({ value });
    }
  }, [props]);

  // Mount and update failures go to the error boundary.
  if (error) throw error.value;
  return target ? null : <div ref={ownRef} className={className} />;
}

function ShadowHost({
  className,
  children,
}: {
  className?: string;
  children: (container: HTMLElement) => ReactNode;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [container, setContainer] = useState<HTMLElement | null>(null);
  const theme = useResolvedTheme();

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    let inner = Array.from(root.children).find(
      (element): element is HTMLElement =>
        element instanceof HTMLElement &&
        element.hasAttribute("data-deck-plugin-root"),
    );
    if (!inner) {
      inner = document.createElement("div");
      inner.setAttribute("data-deck-plugin-root", "");
      root.append(inner);
    }
    setContainer(inner);
  }, []);

  useLayoutEffect(() => {
    hostRef.current?.setAttribute("data-theme", theme);
    if (!container) return;
    container.setAttribute("data-theme", theme);
    container.style.colorScheme = theme;
  }, [theme, container]);

  return (
    <div ref={hostRef} className={className} data-deck-plugin-shadow="">
      {container ? children(container) : null}
    </div>
  );
}
