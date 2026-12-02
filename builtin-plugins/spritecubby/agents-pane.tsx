import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ArrowUpRight,
  Building2,
  Copy,
  Crosshair,
  Folder,
  MessageSquare,
  Pin,
  PinOff,
  Play,
  Plus,
  Search,
  Tag,
  X,
} from "lucide-react";
import type { SlotProps, ViewProps } from "../../plugin-sdk";
import {
  formatAbsoluteSessionTime,
  formatCompactRelativeTime,
} from "../../web/session-list-model";
import {
  FloatingPanel,
  MenuItem,
  MenuSeparator,
  type PopoverAnchor,
} from "../sessions/popover";
import {
  AgentGroupHeader,
  AgentHoverCard,
  AgentListViewOptionsButton,
  AgentRow,
} from "./agent-list-parts";
import {
  AGENT_LIST_COLLAPSED_STORAGE_KEY,
  AGENT_PINS_STORAGE_KEY,
  agentKey,
  agentSortTime,
  buildAgentListGroups,
  countAgentStatuses,
  collectAgentLabels,
  labelKey,
  matchesAgentLabel,
  matchesAgentQuery,
  matchesAgentShow,
  persistAgentListViewOptions,
  persistStoredKeys,
  readAgentListViewOptions,
  readStoredKeys,
  togglePinnedKey,
  type AgentListGroup,
  type AgentListShow,
  type AgentListViewOptions,
} from "./agents-model";
import type { SpriteCubbyStore } from "./store";
import type { OfficeAgent } from "./types";
import { AgentDot, Button, SpriteIcon, useFrame, useStore } from "./ui-parts";

/** A Codex agent whose session Codex Deck can open: it started, in one of Codex Deck's homes. */
export const hasCodexSession = (agent: OfficeAgent) =>
  agent.provider === "codex" &&
  agent.homeId !== null &&
  Boolean(agent.sessionId) &&
  !agent.sessionId.startsWith("pending-");

const HOVER_CARD_DELAY_MS = 700;
const HOVER_CARD_CLOSE_MS = 120;
const HOVER_CARD_WARM_MS = 400;

const SHOW_FILTER_LABELS: Record<Exclude<AgentListShow, "all">, string> = {
  working: "Working",
  waiting: "Waiting for you",
  error: "Errors",
};

const CHIP =
  "inline-flex h-6 max-w-full items-center gap-1 rounded-full border border-zinc-700 pr-1.5 pl-2 text-[11px] text-zinc-300 transition-colors hover:border-zinc-500 hover:text-zinc-100";

type MenuState =
  | {
      kind: "agent";
      key: string;
      anchor: PopoverAnchor;
      trigger: HTMLElement | null;
    }
  | {
      kind: "group";
      group: AgentListGroup;
      anchor: PopoverAnchor;
      trigger: HTMLElement | null;
    };

/**
 * The left pane while SpriteCubby is open: the office's agents, laid out like
 * the Codex pane's session list. Agents group by town (or room or status),
 * sort by activity, creation, name or status, and can be filtered, pinned
 * and collapsed; the choices stay in this browser.
 */
export function createAgentsPane(store: SpriteCubbyStore) {
  return function SpriteCubbyAgents(_props: ViewProps) {
    const snapshot = useStore(store);
    const frame = useFrame(store);
    const status = snapshot.state?.status;
    const running = status?.phase === "running";
    const agents = snapshot.agents;

    const [search, setSearch] = useState("");
    const [options, setOptions] = useState<AgentListViewOptions>(() =>
      readAgentListViewOptions(),
    );
    const updateOptions = useCallback((next: AgentListViewOptions) => {
      setOptions(next);
      persistAgentListViewOptions(next);
    }, []);
    const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(
      () => new Set(readStoredKeys(AGENT_LIST_COLLAPSED_STORAGE_KEY)),
    );
    const [pins, setPins] = useState<string[]>(() =>
      readStoredKeys(AGENT_PINS_STORAGE_KEY),
    );
    const [menu, setMenu] = useState<MenuState | null>(null);
    const [now, setNow] = useState(() => Date.now());
    const listRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
      const timer = window.setInterval(() => {
        if (document.visibilityState === "visible") setNow(Date.now());
      }, 30_000);
      return () => window.clearInterval(timer);
    }, []);

    const query = search.trim().toLowerCase();
    const searching = query.length > 0;
    const towns = useMemo(() => {
      const names = new Map<string, string>();
      for (const agent of agents) names.set(agent.town, agent.townName);
      return [...names]
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name));
    }, [agents]);
    const townFilter = options.town;
    const labelFilter = options.label;
    const labels = useMemo(() => collectAgentLabels(agents), [agents]);
    const pinnedSet = useMemo(() => new Set(pins), [pins]);

    const visible = useMemo(
      () =>
        agents.filter(
          (agent) =>
            (!townFilter || agent.town === townFilter) &&
            matchesAgentLabel(agent, labelFilter) &&
            matchesAgentShow(agent, options.show) &&
            matchesAgentQuery(agent, query),
        ),
      [agents, options.show, query, townFilter, labelFilter],
    );
    const groups = useMemo(
      () =>
        buildAgentListGroups(visible, {
          groupBy: searching ? "none" : options.groupBy,
          sortBy: options.sortBy,
          pinnedKeys: searching ? undefined : pinnedSet,
        }),
      [options.groupBy, options.sortBy, pinnedSet, searching, visible],
    );
    const byKey = useMemo(
      () => new Map(agents.map((agent) => [agentKey(agent), agent])),
      [agents],
    );

    const selectedKey =
      frame.selection?.kind === "agent" && frame.town
        ? `${frame.town}/${frame.selection.id}`
        : null;
    // Follow the office: an agent chosen there scrolls into view here.
    useEffect(() => {
      if (!selectedKey) return;
      const row = listRef.current?.querySelector<HTMLElement>(
        `[data-agent-key="${CSS.escape(selectedKey)}"]`,
      );
      row?.scrollIntoView({ block: "nearest" });
    }, [selectedKey]);

    const toggleGroup = useCallback((key: string) => {
      setCollapsed((current) => {
        const next = new Set(current);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        persistStoredKeys(AGENT_LIST_COLLAPSED_STORAGE_KEY, [...next]);
        return next;
      });
    }, []);
    const togglePin = useCallback((key: string) => {
      setPins((current) => {
        const next = togglePinnedKey(current, key);
        persistStoredKeys(AGENT_PINS_STORAGE_KEY, next);
        return next;
      });
    }, []);

    // Hover card: opens after a dwell, then follows the pointer between rows.
    const [hoverCard, setHoverCard] = useState<{
      key: string;
      rect: DOMRect;
    } | null>(null);
    const openTimer = useRef<number | null>(null);
    const closeTimer = useRef<number | null>(null);
    const warmUntil = useRef(0);
    const cardOpen = useRef(false);
    cardOpen.current = hoverCard !== null;
    const menuOpen = useRef(false);
    menuOpen.current = menu !== null;
    const clearHoverTimers = useCallback(() => {
      if (openTimer.current !== null) window.clearTimeout(openTimer.current);
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
      openTimer.current = null;
      closeTimer.current = null;
    }, []);
    const closeHoverCard = useCallback(() => {
      clearHoverTimers();
      if (cardOpen.current) warmUntil.current = Date.now() + HOVER_CARD_WARM_MS;
      setHoverCard(null);
    }, [clearHoverTimers]);
    const handleHoverStart = useCallback(
      (key: string, element: HTMLElement) => {
        clearHoverTimers();
        if (menuOpen.current || !window.matchMedia("(hover: hover)").matches)
          return;
        const show = () =>
          setHoverCard({ key, rect: element.getBoundingClientRect() });
        if (cardOpen.current || Date.now() < warmUntil.current) show();
        else openTimer.current = window.setTimeout(show, HOVER_CARD_DELAY_MS);
      },
      [clearHoverTimers],
    );
    const handleHoverEnd = useCallback(() => {
      if (openTimer.current !== null) window.clearTimeout(openTimer.current);
      openTimer.current = null;
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
      closeTimer.current = window.setTimeout(() => {
        closeTimer.current = null;
        closeHoverCard();
      }, HOVER_CARD_CLOSE_MS);
    }, [closeHoverCard]);
    useEffect(() => clearHoverTimers, [clearHoverTimers]);

    const openAgentMenu = useCallback(
      (key: string, anchor: PopoverAnchor, trigger: HTMLElement | null) => {
        closeHoverCard();
        setMenu({ kind: "agent", key, anchor, trigger });
      },
      [closeHoverCard],
    );
    const openGroupMenu = useCallback(
      (
        group: AgentListGroup,
        anchor: PopoverAnchor,
        trigger: HTMLElement | null,
      ) => {
        closeHoverCard();
        setMenu({ kind: "group", group, anchor, trigger });
      },
      [closeHoverCard],
    );
    const closeMenu = useCallback(() => setMenu(null), []);
    const menuTriggerRef = useRef<HTMLElement | null>(null);
    menuTriggerRef.current = menu?.trigger ?? null;

    const selectAgent = useCallback(
      (key: string) => {
        const agent = byKey.get(key);
        if (agent) store.showAgent(agent);
      },
      [byKey],
    );
    const openSession = useCallback(
      (key: string) => {
        const agent = byKey.get(key);
        if (agent) store.openSession(agent);
      },
      [byKey],
    );

    const setTownFilter = (town: string | null) =>
      updateOptions({ ...options, town });
    const clearFilters = () => {
      setSearch("");
      updateOptions({ ...options, show: "all", town: null, label: null });
    };

    const renderMenu = (): ReactNode => {
      if (!menu) return null;
      if (menu.kind === "group") {
        const { group } = menu;
        const town = group.town;
        const first = group.agents[0];
        if (!town) return null;
        return (
          <FloatingPanel
            anchor={menu.anchor}
            role="menu"
            label={`Actions for ${group.label}`}
            triggerRef={menuTriggerRef}
            onClose={closeMenu}
            className="w-[224px]"
          >
            {first ? (
              <MenuItem
                icon={Crosshair}
                label={
                  group.kind === "room"
                    ? "Show room in office"
                    : "Show town in office"
                }
                onSelect={() => {
                  closeMenu();
                  store.showAgent(first, { panel: false });
                }}
              />
            ) : null}
            {towns.length > 1 ? (
              <MenuItem
                icon={Building2}
                label={
                  townFilter === town ? "Show all towns" : "Show only this town"
                }
                onSelect={() => {
                  closeMenu();
                  setTownFilter(townFilter === town ? null : town);
                }}
              />
            ) : null}
            {group.kind === "room" && first?.cwd ? (
              <MenuItem
                icon={Copy}
                label="Copy room folder"
                onSelect={() => {
                  closeMenu();
                  store.copy(first.cwd, "folder");
                }}
              />
            ) : null}
          </FloatingPanel>
        );
      }
      const agent = byKey.get(menu.key);
      if (!agent) return null;
      const pinned = pinnedSet.has(menu.key);
      const sessionReady = Boolean(
        agent.sessionId && !agent.sessionId.startsWith("pending-"),
      );
      return (
        <FloatingPanel
          anchor={menu.anchor}
          role="menu"
          label={`Actions for ${agent.name}`}
          triggerRef={menuTriggerRef}
          onClose={closeMenu}
          className="w-[232px]"
        >
          <MenuItem
            icon={Crosshair}
            label="Show in office"
            onSelect={() => {
              closeMenu();
              store.showAgent(agent);
            }}
          />
          {hasCodexSession(agent) ? (
            <MenuItem
              icon={MessageSquare}
              label="Open session in Codex"
              onSelect={() => {
                closeMenu();
                store.openSession(agent);
              }}
            />
          ) : null}
          <MenuItem
            icon={pinned ? PinOff : Pin}
            label={pinned ? "Unpin" : "Pin"}
            onSelect={() => {
              closeMenu();
              togglePin(menu.key);
            }}
          />
          <MenuSeparator />
          {sessionReady ? (
            <MenuItem
              icon={Copy}
              label="Copy session ID"
              onSelect={() => {
                closeMenu();
                store.copy(agent.sessionId, "session ID");
              }}
            />
          ) : null}
          {agent.cwd ? (
            <MenuItem
              icon={Copy}
              label="Copy working folder"
              onSelect={() => {
                closeMenu();
                store.copy(agent.cwd, "working folder");
              }}
            />
          ) : null}
          {towns.length > 1 ? (
            <MenuItem
              icon={Folder}
              label={
                townFilter === agent.town
                  ? "Show all towns"
                  : `Show only ${agent.townName}`
              }
              onSelect={() => {
                closeMenu();
                setTownFilter(townFilter === agent.town ? null : agent.town);
              }}
            />
          ) : null}
        </FloatingPanel>
      );
    };

    const multiTown = towns.length > 1;
    /** Where an agent is, leaving out what its group header already says. */
    const locationOf = (agent: OfficeAgent, group: AgentListGroup) => {
      const inRoomGroup = group.kind === "room";
      const inTownGroup = group.kind === "town";
      const parts = [
        multiTown && !inTownGroup && !inRoomGroup && !townFilter
          ? agent.townName
          : "",
        inRoomGroup ? "" : agent.roomName,
      ].filter(Boolean);
      return parts.join(" · ");
    };

    const filtersActive =
      options.show !== "all" ||
      Boolean(townFilter) ||
      Boolean(labelFilter) ||
      searching;
    const total = agents.length;
    const shown = visible.length;
    const counts = useMemo(() => countAgentStatuses(visible), [visible]);
    const hoveredAgent = hoverCard ? byKey.get(hoverCard.key) : undefined;
    const sortTitle =
      options.sortBy === "created" ? "Created" : "Last activity";
    const plural = (count: number) => (count === 1 ? "" : "s");

    if (!running)
      return (
        <div className="session-list-surface flex h-full min-h-0 flex-col bg-zinc-950">
          <div className="px-2 py-6 text-center text-xs leading-5 text-zinc-500">
            <SpriteIcon size={28} className="mx-auto mb-2 text-zinc-600" />
            {status?.phase === "unconfigured" ||
            !snapshot.state?.settings.source
              ? "Set up SpriteCubby in the office view to see its agents here."
              : "The office is not running."}
            {snapshot.state?.settings.source ? (
              <div className="mt-3 flex justify-center">
                <Button icon={Play} onClick={() => void store.control("start")}>
                  Start office
                </Button>
              </div>
            ) : null}
          </div>
        </div>
      );

    return (
      <div className="session-list-surface @container flex h-full min-h-0 flex-col overflow-hidden bg-zinc-950">
        <div className="space-y-1.5 px-2 pb-1.5">
          <div className="flex min-w-0 items-center gap-1">
            <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md bg-zinc-800/40 px-2 text-zinc-500 transition-colors focus-within:bg-zinc-800/70 hover:bg-zinc-800/60 pointer-coarse:h-9">
              <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <input
                type="text"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && search) {
                    event.preventDefault();
                    setSearch("");
                  }
                }}
                placeholder="Search agents..."
                aria-label="Search agents"
                className="min-w-0 flex-1 bg-transparent text-[13px] text-zinc-200 placeholder-zinc-500 focus:outline-none pointer-coarse:text-base"
              />
              {search ? (
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  className="inline-flex shrink-0 text-zinc-500 transition-colors hover:text-zinc-300"
                  aria-label="Clear search"
                  title="Clear search"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              ) : null}
            </div>
            <AgentListViewOptionsButton
              options={options}
              onChange={updateOptions}
              towns={towns}
              labels={labels}
            />
            <button
              type="button"
              title="New agent in the town the office shows"
              aria-label="New agent"
              disabled={frame.state !== "connected"}
              onClick={() => store.frame.command("agents.create")}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-zinc-100 px-2 text-[12px] font-medium text-zinc-950 transition-colors hover:bg-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60 disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:h-9"
            >
              <Plus
                className="h-3.5 w-3.5"
                strokeWidth={2.25}
                aria-hidden="true"
              />
              <span className="@max-[15rem]:hidden">New</span>
            </button>
          </div>
          {townFilter || labelFilter || options.show !== "all" ? (
            <div className="flex flex-wrap gap-1">
              {townFilter ? (
                <button
                  type="button"
                  onClick={() => setTownFilter(null)}
                  title="Click to show every town."
                  className={CHIP}
                >
                  <Building2
                    className="h-3 w-3 shrink-0"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span className="truncate">
                    {towns.find((town) => town.id === townFilter)?.name ??
                      townFilter}
                  </span>
                  <X
                    className="h-3 w-3 shrink-0"
                    aria-label="Clear town filter"
                  />
                </button>
              ) : null}
              {labelFilter ? (
                <button
                  type="button"
                  onClick={() => updateOptions({ ...options, label: null })}
                  title="Click to show agents with any label."
                  className={CHIP}
                >
                  <Tag
                    className="h-3 w-3 shrink-0"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span className="truncate">
                    {labels.find(
                      (label) => labelKey(label) === labelKey(labelFilter),
                    ) ?? labelFilter}
                  </span>
                  <X
                    className="h-3 w-3 shrink-0"
                    aria-label="Clear label filter"
                  />
                </button>
              ) : null}
              {options.show !== "all" ? (
                <button
                  type="button"
                  onClick={() => updateOptions({ ...options, show: "all" })}
                  className={CHIP}
                >
                  {SHOW_FILTER_LABELS[options.show]}
                  <X
                    className="h-3 w-3 shrink-0"
                    aria-label="Show all agents"
                  />
                </button>
              ) : null}
            </div>
          ) : null}
          {snapshot.agentsError && agents.length ? (
            <p className="px-0.5 text-[10px] text-rose-400" role="alert">
              {snapshot.agentsError}
            </p>
          ) : null}
        </div>

        <div
          ref={listRef}
          className="min-h-0 flex-1 overflow-y-auto"
          onScroll={hoverCard ? closeHoverCard : undefined}
        >
          {groups.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-3 py-8 text-center text-xs text-zinc-600">
              <p>
                {snapshot.agentsError && !agents.length
                  ? snapshot.agentsError
                  : filtersActive && agents.length
                    ? "No agents match"
                    : "No agents yet. Create one in the office."}
              </p>
              {filtersActive && agents.length ? (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="rounded px-2 py-1 text-zinc-400 underline-offset-2 hover:text-zinc-200 hover:underline"
                >
                  Clear search and filters
                </button>
              ) : null}
            </div>
          ) : (
            groups.map((group, index) => {
              const isCollapsed =
                Boolean(group.label) && collapsed.has(group.key);
              return (
                <section key={group.key} className="px-2">
                  {group.label ? (
                    <div className={index > 0 ? "pt-2" : ""}>
                      <AgentGroupHeader
                        group={group}
                        collapsed={isCollapsed}
                        counts={countAgentStatuses(group.agents)}
                        shownInOffice={
                          group.kind === "town" &&
                          multiTown &&
                          group.town === frame.town
                        }
                        timeLabel={formatCompactRelativeTime(group.time, now)}
                        timeTitle={`${sortTitle}: ${formatAbsoluteSessionTime(group.time)}`}
                        onToggle={toggleGroup}
                        onOpenMenu={
                          group.kind === "town" || group.kind === "room"
                            ? openGroupMenu
                            : undefined
                        }
                      />
                    </div>
                  ) : null}
                  {isCollapsed ? null : (
                    <ul className="space-y-px py-px" role="list">
                      {group.agents.map((agent) => {
                        const key = agentKey(agent);
                        const time = agentSortTime(
                          agent,
                          options.sortBy === "created" ? "created" : "activity",
                        );
                        return (
                          <li key={key}>
                            <AgentRow
                              agent={agent}
                              agentKey={key}
                              selected={key === selectedKey}
                              density={options.density}
                              location={locationOf(agent, group)}
                              timeLabel={formatCompactRelativeTime(time, now)}
                              timeTitle={`${sortTitle}: ${formatAbsoluteSessionTime(time)}`}
                              pinned={pinnedSet.has(key)}
                              menuOpen={
                                menu?.kind === "agent" && menu.key === key
                              }
                              canOpenSession={hasCodexSession(agent)}
                              onSelect={selectAgent}
                              onOpenSession={openSession}
                              onOpenMenu={openAgentMenu}
                              onHoverStart={handleHoverStart}
                              onHoverEnd={handleHoverEnd}
                            />
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              );
            })
          )}
        </div>

        <div className="px-3 py-1.5">
          <div className="text-center text-[10px] text-zinc-600 tabular-nums">
            {shown === total
              ? `${total} agent${plural(total)}`
              : `${shown} of ${total} agent${plural(total)}`}
            {counts.working ? ` · ${counts.working} working` : ""}
            {counts.waiting ? ` · ${counts.waiting} waiting` : ""}
            {counts.error
              ? ` · ${counts.error} error${plural(counts.error)}`
              : ""}
          </div>
        </div>
        {renderMenu()}
        {hoveredAgent && hoverCard ? (
          <AgentHoverCard
            agent={hoveredAgent}
            anchor={hoverCard.rect}
            pinned={pinnedSet.has(hoverCard.key)}
            now={now}
          />
        ) : null}
      </div>
    );
  };
}

/** Above a conversation whose session is an office agent's: who it is, and a way there. */
export function createSessionChip(store: SpriteCubbyStore) {
  return function SpriteCubbySessionChip({
    context,
  }: SlotProps<"session.toolbar">) {
    useStore(store);
    const agent = store.agentFor(context.threadId, context.homeId);
    if (!agent) return null;
    return (
      <div className="flex min-w-0 items-center gap-2 border-b border-violet-500/20 bg-violet-500/[0.06] px-4 py-1.5 text-xs text-zinc-400">
        <SpriteIcon size={14} className="shrink-0 text-violet-300" />
        <AgentDot status={agent.status} />
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium text-zinc-200">{agent.name}</span> works
          on this session in SpriteCubby
          {agent.townName ? ` · ${agent.townName}` : ""}
          {agent.activity ? (
            <span className="text-zinc-500"> · {agent.activity}</span>
          ) : null}
        </span>
        <button
          type="button"
          onClick={() => store.showAgent(agent)}
          className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-md px-2 text-xs font-medium text-violet-200 hover:bg-violet-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400/50"
        >
          Show in office
          <ArrowUpRight className="size-3.5" aria-hidden />
        </button>
      </div>
    );
  };
}
