import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import type { CodexHomeDescriptor } from "@codex-deck/api";
import {
  Check,
  ChevronDown,
  House,
  LoaderCircle,
  Plus,
  type LucideIcon,
} from "lucide-react";
import { AiButton } from "../ai/ai-button";

/** Whether what the selected entry runs is up, shown left of the picker. */
export interface HomeRunStatus {
  state: "up" | "starting" | "down";
  /** The button's tooltip and accessible name. */
  title: string;
  /** Offered while down: start it by hand. */
  onStart?: () => void;
}

/** The picker's wording, so other home lists (agents' homes) can reuse it. */
export interface HomeSelectorLabels {
  /** The trigger's accessible name, before the selected label. */
  subject: string;
  /** The menu's heading. */
  heading: string;
  /** The menu's and the list's accessible names. */
  menu: string;
  list: string;
  loading: string;
  fallback: string;
  addHome: string;
  addProvider: string;
  /** Badge of the default entry. */
  defaultBadge: string;
}

const CODEX_LABELS: HomeSelectorLabels = {
  subject: "Codex home",
  heading: "Codex homes, chat providers and agents",
  menu: "Codex homes",
  list: "Available Codex homes",
  loading: "Loading homes…",
  fallback: "Main",
  addHome: "Add Codex home",
  addProvider: "Add chat provider",
  defaultBadge: "Default",
};

interface CodexHomeSelectorProps {
  homes: CodexHomeDescriptor[];
  selectedHomeId: string;
  loading: boolean;
  onSelectHome: (homeId: string) => void;
  onAddHome: () => void;
  /** Without it the menu offers no chat providers. */
  onAddProvider?: () => void;
  /** Offered while the Agents built-in runs: add an agent home (ACP). */
  onAddAgent?: () => void;
  onOpen?: () => void;
  labels?: Partial<HomeSelectorLabels>;
  icon?: LucideIcon;
  /** A note under an entry's label (shown for available entries too). */
  detail?: (home: CodexHomeDescriptor) => string | null;
  disabled?: boolean;
  /** The trigger's tooltip. */
  title?: string;
  /** The selected entry's run status; no button without it. */
  status?: HomeRunStatus | null;
}

export default function CodexHomeSelector({
  homes,
  selectedHomeId,
  loading,
  onSelectHome,
  onAddHome,
  onAddProvider,
  onAddAgent,
  onOpen,
  labels: labelOverrides,
  icon: Icon = House,
  detail,
  disabled = false,
  title,
  status,
}: CodexHomeSelectorProps) {
  const labels = { ...CODEX_LABELS, ...labelOverrides };
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const selectedHome = homes.find((home) => home.id === selectedHomeId);
  const label = loading
    ? labels.loading
    : (selectedHome?.label ?? labels.fallback);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const menu = menuRef.current;
    const selected = menu?.querySelector<HTMLButtonElement>(
      '[aria-checked="true"]:not(:disabled)',
    );
    (
      selected ??
      menu?.querySelector<HTMLButtonElement>("button:not(:disabled)")
    )?.focus();

    const handlePointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [isOpen]);

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" || event.key === "Tab") {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
      }
      setIsOpen(false);
      triggerRef.current?.focus();
      return;
    }
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>(
        "button:not(:disabled)",
      ) ?? [],
    );
    const currentIndex = items.indexOf(
      document.activeElement as HTMLButtonElement,
    );
    let nextIndex: number;
    switch (event.key) {
      case "ArrowDown":
        nextIndex = (currentIndex + 1) % items.length;
        break;
      case "ArrowUp":
        nextIndex = (currentIndex - 1 + items.length) % items.length;
        break;
      case "Home":
        nextIndex = 0;
        break;
      case "End":
        nextIndex = items.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    items[nextIndex]?.focus();
  };

  return (
    <div
      ref={containerRef}
      className="relative"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setIsOpen(false);
        }
      }}
    >
      <div data-ai-surface="" className="flex items-center gap-0.5">
        {status && !loading && (
          <button
            type="button"
            data-run-state={status.state}
            aria-label={status.title}
            title={status.title}
            aria-busy={status.state === "starting"}
            disabled={status.state !== "down" || !status.onStart}
            onClick={status.onStart}
            className="flex h-8 w-6 shrink-0 items-center justify-center rounded-lg transition-colors enabled:hover:bg-zinc-800/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/50 disabled:cursor-default"
          >
            {status.state === "starting" ? (
              <span className="relative flex h-4 w-4 items-center justify-center">
                <LoaderCircle
                  className="absolute h-4 w-4 animate-spin text-amber-500"
                  aria-hidden="true"
                />
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500" />
              </span>
            ) : (
              <span
                className={`h-2.5 w-2.5 rounded-full ${status.state === "up" ? "bg-emerald-500" : "bg-red-500"}`}
              />
            )}
          </button>
        )}
        <button
          ref={triggerRef}
          type="button"
          disabled={loading || disabled}
          title={title}
          aria-label={`${labels.subject}: ${label}`}
          aria-haspopup="menu"
          aria-expanded={isOpen}
          aria-controls={isOpen ? menuId : undefined}
          onClick={() => {
            if (!isOpen) onOpen?.();
            setIsOpen((current) => !current);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              onOpen?.();
              setIsOpen(true);
            }
          }}
          className={`flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-left text-[13px] text-zinc-300 transition-colors hover:bg-zinc-800/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/50 disabled:cursor-wait disabled:opacity-60 ${isOpen ? "bg-zinc-800/60" : ""}`}
        >
          <Icon className="h-4 w-4 shrink-0 text-zinc-400" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">{label}</span>
          <ChevronDown
            aria-hidden="true"
            className={`h-4 w-4 shrink-0 text-zinc-500 transition-transform ${isOpen ? "rotate-180" : ""}`}
          />
        </button>
        {selectedHome && !loading && !disabled && (
          <AiButton
            id="origin"
            className="deck-ai-inline"
            title={selectedHome.label}
            scope="home"
            defaultHomeId={selectedHome.id}
            docPath={
              selectedHome.kind === "llm"
                ? "/doc/homes/chat"
                : selectedHome.kind === "agent"
                  ? "/doc/homes/agents"
                  : "/doc/homes/codex"
            }
            preset={
              selectedHome.kind === "llm"
                ? "Help use and troubleshoot this chat provider in Codex Deck. Curl the live chat providers documentation URL below to inspect configured providers, endpoints, and proxy settings. Explain how to start a conversation, choose models and change provider settings. Ask for non-sensitive error details and never request API keys."
                : selectedHome.kind === "agent"
                  ? "Help use this agent home in Codex Deck. Curl the live agent homes documentation URL below to inspect configured ACP agents, settings, and guides. Explain agent sessions, connection status, sign-in and permissions. Ask for the agent type and non-sensitive error details before diagnosing."
                  : "Help use this Codex home in Codex Deck. Curl the live Codex homes documentation URL below to inspect configured homes, multi-home routing, and per-home config overrides. Explain its projects, session history, settings and how to switch homes. Do not assume the current project or read private configuration files."
            }
            suggestions={["How do I use this home?", "Help me check my setup"]}
          />
        )}
      </div>

      {isOpen && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={labels.menu}
          onKeyDown={handleMenuKeyDown}
          className="absolute left-0 right-0 z-40 mt-1.5 overflow-hidden rounded-xl border border-zinc-700/60 bg-zinc-900 p-1 shadow-xl"
        >
          <div
            className="px-2.5 pb-1.5 pt-2 text-[11px] font-medium text-zinc-500"
            aria-hidden="true"
          >
            {labels.heading}
          </div>
          <div
            role="group"
            aria-label={labels.list}
            className="max-h-[min(20rem,calc(100dvh-12rem))] overflow-y-auto overscroll-contain"
          >
            {homes.map((home) => {
              const selected = home.id === selectedHomeId;
              const note = home.available
                ? (detail?.(home) ?? null)
                : home.unavailableReason || "Unavailable";
              return (
                <button
                  key={home.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  disabled={!home.available}
                  tabIndex={-1}
                  title={home.unavailableReason || home.label}
                  onClick={() => {
                    setIsOpen(false);
                    triggerRef.current?.focus();
                    onSelectHome(home.id);
                  }}
                  className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-zinc-800/70 focus:bg-zinc-800/70 focus:outline-none disabled:cursor-not-allowed disabled:opacity-45 sm:min-h-9"
                >
                  <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                    {selected && (
                      <Check
                        className="h-3.5 w-3.5 text-cyan-400"
                        aria-hidden="true"
                      />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium text-zinc-100">
                      {home.label}
                    </span>
                    {note && (
                      <span className="mt-0.5 block truncate text-[11px] text-zinc-500">
                        {note}
                      </span>
                    )}
                  </span>
                  {(home.isMain || home.kind) && (
                    <span className="shrink-0 text-[10px] text-zinc-500">
                      {home.isMain
                        ? labels.defaultBadge
                        : home.kind === "agent"
                          ? "Agent"
                          : "Chat provider"}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          <div
            role="separator"
            className="mx-1 my-1 border-t border-zinc-700/60"
          />
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            onClick={() => {
              setIsOpen(false);
              onAddHome();
            }}
            className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] text-zinc-300 transition-colors hover:bg-zinc-800/70 hover:text-zinc-100 focus:bg-zinc-800/70 focus:text-zinc-100 focus:outline-none"
          >
            <Plus
              className="h-4 w-4 shrink-0 text-zinc-400"
              aria-hidden="true"
            />
            {labels.addHome}
          </button>
          {onAddProvider && (
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={() => {
                setIsOpen(false);
                onAddProvider();
              }}
              className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] text-zinc-300 hover:bg-zinc-800/70 focus:bg-zinc-800/70"
            >
              <Plus
                className="h-3.5 w-3.5 shrink-0 text-zinc-400"
                aria-hidden="true"
              />
              {labels.addProvider}
            </button>
          )}
          {onAddAgent && (
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={() => {
                setIsOpen(false);
                onAddAgent();
              }}
              className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] text-zinc-300 hover:bg-zinc-800/70 focus:bg-zinc-800/70"
            >
              <Plus
                className="h-3.5 w-3.5 shrink-0 text-zinc-400"
                aria-hidden="true"
              />
              Add agent home
            </button>
          )}
        </div>
      )}
    </div>
  );
}
