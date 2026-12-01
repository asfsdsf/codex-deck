import { useMemo, useState } from "react";
import { ArrowUpRight, MessageSquare, Play, Plus, Search } from "lucide-react";
import type { SlotProps, ViewProps } from "../../plugin-sdk";
import type { SpriteCubbyStore } from "./store";
import type { OfficeAgent } from "./types";
import {
  AGENT_STATUS_LABEL,
  AgentDot,
  Button,
  SpriteIcon,
  useFrame,
  useStore,
} from "./ui-parts";

/** An agent whose Codex session the Codex pane can open. */
/** A Codex agent whose session Codex Deck can open: it started, in one of Codex Deck's homes. */
export const hasCodexSession = (agent: OfficeAgent) =>
  agent.provider === "codex" &&
  agent.homeId !== null &&
  Boolean(agent.sessionId) &&
  !agent.sessionId.startsWith("pending-");

function AgentRow({
  agent,
  selected,
  store,
}: {
  agent: OfficeAgent;
  selected: boolean;
  store: SpriteCubbyStore;
}) {
  return (
    <li
      className={`group flex min-w-0 items-center gap-1 rounded-lg pr-1 ${selected ? "bg-zinc-800/80" : "hover:bg-zinc-800/50"}`}
    >
      <button
        type="button"
        onClick={() => store.showAgent(agent)}
        className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-400/60"
        title={`Show ${agent.name} in the office`}
      >
        <AgentDot status={agent.status} />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className="truncate text-[13px] text-zinc-100">
              {agent.name}
            </span>
            <span className="shrink-0 text-[10px] uppercase tracking-wide text-zinc-500">
              {agent.providerName}
            </span>
          </span>
          <span className="block truncate text-[11px] text-zinc-500">
            {agent.activity || AGENT_STATUS_LABEL[agent.status]}
          </span>
        </span>
      </button>
      {hasCodexSession(agent) ? (
        <button
          type="button"
          onClick={() => store.openSession(agent)}
          className="inline-flex size-9 shrink-0 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-zinc-700/60 hover:text-cyan-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60 sm:size-8"
          title={`Open ${agent.name}'s session in the Codex pane`}
          aria-label={`Open ${agent.name}'s session in the Codex pane`}
        >
          <MessageSquare className="size-3.5" aria-hidden />
        </button>
      ) : null}
    </li>
  );
}

/** The left pane while SpriteCubby is open: the office's agents, by town. */
export function createAgentsPane(store: SpriteCubbyStore) {
  return function SpriteCubbyAgents(_props: ViewProps) {
    const snapshot = useStore(store);
    const frame = useFrame(store);
    const [query, setQuery] = useState("");
    const status = snapshot.state?.status;
    const running = status?.phase === "running";
    const towns = useMemo(() => {
      const needle = query.trim().toLowerCase();
      const groups = new Map<string, { name: string; agents: OfficeAgent[] }>();
      for (const agent of snapshot.agents) {
        if (
          needle &&
          !`${agent.name} ${agent.activity} ${agent.cwd} ${agent.providerName}`
            .toLowerCase()
            .includes(needle)
        )
          continue;
        const group = groups.get(agent.town) ?? {
          name: agent.townName,
          agents: [],
        };
        group.agents.push(agent);
        groups.set(agent.town, group);
      }
      return [...groups.entries()];
    }, [snapshot.agents, query]);
    const selectedId =
      frame.selection?.kind === "agent" ? frame.selection.id : null;

    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="space-y-2 px-2 pb-2 pt-1">
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-zinc-500"
              aria-hidden
            />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search agents"
              aria-label="Search agents"
              className="h-9 w-full min-w-0 rounded-lg border border-zinc-800 bg-zinc-900/70 pl-8 pr-2 text-[13px] text-zinc-100 placeholder:text-zinc-500 focus:border-cyan-500/50 focus:outline-none"
            />
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          {!running ? (
            <div className="px-2 py-6 text-center text-xs leading-5 text-zinc-500">
              <SpriteIcon size={28} className="mx-auto mb-2 text-zinc-600" />
              {status?.phase === "unconfigured" ||
              !snapshot.state?.settings.source
                ? "Set up SpriteCubby in the office view to see its agents here."
                : "The office is not running."}
              {snapshot.state?.settings.source &&
              status?.phase !== "running" ? (
                <div className="mt-3 flex justify-center">
                  <Button
                    icon={Play}
                    onClick={() => void store.control("start")}
                  >
                    Start office
                  </Button>
                </div>
              ) : null}
            </div>
          ) : towns.length === 0 ? (
            <p className="px-2 py-6 text-center text-xs leading-5 text-zinc-500">
              {snapshot.agentsError ??
                (query
                  ? "No agents match."
                  : "No agents yet. Create one in the office.")}
            </p>
          ) : (
            towns.map(([id, group]) => (
              <section key={id} className="mb-2">
                {towns.length > 1 ? (
                  <h3 className="px-2 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-zinc-500">
                    {group.name} · {group.agents.length}
                  </h3>
                ) : null}
                <ul className="space-y-0.5">
                  {group.agents.map((agent) => (
                    <AgentRow
                      key={`${agent.town}/${agent.id}`}
                      agent={agent}
                      selected={agent.id === selectedId}
                      store={store}
                    />
                  ))}
                </ul>
              </section>
            ))
          )}
        </div>
        {running ? (
          <div className="border-t border-zinc-800/60 p-2">
            <Button
              icon={Plus}
              disabled={frame.state !== "connected"}
              onClick={() => store.frame.command("agents.create")}
            >
              New agent
            </Button>
          </div>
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
