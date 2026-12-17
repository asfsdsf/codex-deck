import { parseSessionKey, sessionKey } from "../agents/types";
import type { OfficeAgent } from "./types";

/**
 * The SpriteCubby left pane's list model: the Codex pane's session list for
 * office agents. Agents group by town (or room or status), sort by activity,
 * creation, name or status, filter by what they are doing, and can be pinned.
 * Browser-safe and free of React so it can be tested on its own.
 */

export type AgentStatus = OfficeAgent["status"];
export type AgentListGroupBy = "town" | "room" | "status" | "none";
export type AgentListSortBy = "activity" | "created" | "name" | "status";
export type AgentListShow = "all" | "working" | "waiting" | "error";
export type AgentListDensity = "compact" | "comfortable";

export interface AgentListViewOptions {
  groupBy: AgentListGroupBy;
  sortBy: AgentListSortBy;
  show: AgentListShow;
  density: AgentListDensity;
  /** List only this town's agents; null lists every town. */
  town: string | null;
  /** List only the agents with this label (ignoring case); null lists every agent. */
  label: string | null;
}

export const DEFAULT_AGENT_LIST_VIEW_OPTIONS: AgentListViewOptions = {
  groupBy: "town",
  sortBy: "activity",
  show: "all",
  density: "comfortable",
  town: null,
  label: null,
};

export const AGENT_LIST_VIEW_STORAGE_KEY =
  "codex-deck:spritecubby:agent-list-view:v1";
export const AGENT_LIST_COLLAPSED_STORAGE_KEY =
  "codex-deck:spritecubby:agent-list-collapsed:v1";
export const AGENT_PINS_STORAGE_KEY = "codex-deck:spritecubby:agent-pins:v1";

export const AGENT_STATUS_LABEL: Record<AgentStatus, string> = {
  starting: "Starting",
  idle: "Idle",
  busy: "Working",
  waiting: "Waiting for you",
  error: "Error",
};

/** Most urgent first: what needs the user, then what is moving. */
export const AGENT_STATUS_ORDER: readonly AgentStatus[] = [
  "waiting",
  "error",
  "busy",
  "starting",
  "idle",
];

const STATUS_RANK = new Map(
  AGENT_STATUS_ORDER.map((status, index) => [status, index]),
);

export function agentStatusRank(status: AgentStatus): number {
  return STATUS_RANK.get(status) ?? AGENT_STATUS_ORDER.length;
}

const AGENT_HOME_PREFIX = "agent:";

/** Where Codex Deck opens an office agent's session (see `OfficeAgent.homeId`). */
export interface AgentSessionTarget {
  /** A Codex thread id, or an agent session's key (`<agent home>/<session>`). */
  threadId: string;
  /** The home's picker id: a Codex home's id, or `agent:<agent home>`. */
  homeId: string;
  /** The agent home's id for an agent session; null for a Codex thread. */
  agentId: string | null;
}

/**
 * Where Codex Deck opens the agent's session, as `ctx.navigate.session`
 * takes it; null before the agent has a session, or when none of Codex
 * Deck's homes has it.
 */
export function agentSessionTarget(
  agent: Pick<OfficeAgent, "homeId" | "sessionId">,
): AgentSessionTarget | null {
  const { homeId, sessionId } = agent;
  if (!homeId || !sessionId || sessionId.startsWith("pending-")) return null;
  if (!homeId.startsWith(AGENT_HOME_PREFIX))
    return { threadId: sessionId, homeId, agentId: null };
  const agentId = homeId.slice(AGENT_HOME_PREFIX.length);
  return agentId
    ? { threadId: sessionKey(agentId, sessionId), homeId, agentId }
    : null;
}

/**
 * The office agent whose session a page shows: a Codex thread in the Codex
 * home `homeId` (a copied home can hold the same thread id), or an agent
 * session's key in the agent home `origin` (`agent:<id>`).
 */
export function findSessionAgent(
  agents: readonly OfficeAgent[],
  shown: { threadId: string | null; homeId?: string; origin?: string },
): OfficeAgent | null {
  const { threadId } = shown;
  if (!threadId) return null;
  if (shown.origin?.startsWith(AGENT_HOME_PREFIX)) {
    const key = parseSessionKey(threadId);
    if (!key) return null;
    return (
      agents.find(
        (agent) =>
          agent.homeId === shown.origin && agent.sessionId === key.sessionId,
      ) ?? null
    );
  }
  return (
    agents.find(
      (agent) =>
        agent.sessionId === threadId &&
        !agent.homeId?.startsWith(AGENT_HOME_PREFIX) &&
        (shown.homeId === undefined || agent.homeId === shown.homeId),
    ) ?? null
  );
}

/** An agent's identity across towns (agent ids are unique only in a town). */
export function agentKey(agent: Pick<OfficeAgent, "town" | "id">): string {
  return `${agent.town}/${agent.id}`;
}

type ReadableStorage = Pick<Storage, "getItem">;
type WritableStorage = Pick<Storage, "setItem">;

function defaultStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function pickOption<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  return typeof value === "string" &&
    (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

export function readAgentListViewOptions(
  storage?: ReadableStorage | null,
): AgentListViewOptions {
  const defaults = DEFAULT_AGENT_LIST_VIEW_OPTIONS;
  try {
    const raw = (storage ?? defaultStorage())?.getItem(
      AGENT_LIST_VIEW_STORAGE_KEY,
    );
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return { ...defaults };
    const value = parsed as Record<string, unknown>;
    return {
      groupBy: pickOption(
        value.groupBy,
        ["town", "room", "status", "none"],
        defaults.groupBy,
      ),
      sortBy: pickOption(
        value.sortBy,
        ["activity", "created", "name", "status"],
        defaults.sortBy,
      ),
      show: pickOption(
        value.show,
        ["all", "working", "waiting", "error"],
        defaults.show,
      ),
      density: pickOption(
        value.density,
        ["compact", "comfortable"],
        defaults.density,
      ),
      town:
        typeof value.town === "string" && value.town.trim()
          ? value.town.trim()
          : null,
      label:
        typeof value.label === "string" && value.label.trim()
          ? value.label.trim()
          : null,
    };
  } catch {
    return { ...defaults };
  }
}

export function persistAgentListViewOptions(
  options: AgentListViewOptions,
  storage?: WritableStorage | null,
): void {
  try {
    (storage ?? defaultStorage())?.setItem(
      AGENT_LIST_VIEW_STORAGE_KEY,
      JSON.stringify(options),
    );
  } catch {
    // Storage can be full or disabled; the options still apply in memory.
  }
}

export function readStoredKeys(
  key: string,
  storage?: ReadableStorage | null,
): string[] {
  try {
    const raw = (storage ?? defaultStorage())?.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? [
          ...new Set(
            parsed
              .filter((item): item is string => typeof item === "string")
              .map((item) => item.trim())
              .filter(Boolean),
          ),
        ]
      : [];
  } catch {
    return [];
  }
}

export function persistStoredKeys(
  key: string,
  values: readonly string[],
  storage?: WritableStorage | null,
): void {
  try {
    (storage ?? defaultStorage())?.setItem(key, JSON.stringify(values));
  } catch {
    // Storage can be full or disabled; the state still applies in memory.
  }
}

/** Pin or unpin `key`; a new pin leads. */
export function togglePinnedKey(
  keys: readonly string[],
  key: string,
): string[] {
  return keys.includes(key)
    ? keys.filter((value) => value !== key)
    : [key, ...keys];
}

export function matchesAgentShow(
  agent: Pick<OfficeAgent, "status">,
  show: AgentListShow,
): boolean {
  switch (show) {
    case "all":
      return true;
    case "working":
      return agent.status === "busy" || agent.status === "starting";
    case "waiting":
      return agent.status === "waiting";
    case "error":
      return agent.status === "error";
  }
}

/** The form two labels are compared in: SpriteCubby ignores case and runs of whitespace. */
export function labelKey(label: string): string {
  return label.replace(/\s+/g, " ").trim().toLowerCase();
}

/** Whether the agent has `label` (ignoring case); every agent matches a null label. */
export function matchesAgentLabel(
  agent: Pick<OfficeAgent, "labels">,
  label: string | null,
): boolean {
  if (!label) return true;
  const key = labelKey(label);
  return (agent.labels ?? []).some((entry) => labelKey(entry) === key);
}

/** Every label the agents have, each once in its first spelling, sorted by name. */
export function collectAgentLabels(
  agents: ReadonlyArray<Pick<OfficeAgent, "labels">>,
): string[] {
  const seen = new Map<string, string>();
  for (const agent of agents)
    for (const label of agent.labels ?? []) {
      const key = labelKey(label);
      if (key && !seen.has(key)) seen.set(key, label);
    }
  return [...seen.values()].sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: "base" }),
  );
}

/**
 * The hue (0–359) a label is drawn in: SpriteCubby's rule (FNV-1a over the
 * lowercased text), so a label has the same colour here as in the office.
 */
export function labelHue(label: string): number {
  let hash = 0x811c9dc5;
  const key = labelKey(label);
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % 360;
}

/** Whether `query` (already lowercased and trimmed) is in anything the row or its card shows. */
export function matchesAgentQuery(agent: OfficeAgent, query: string): boolean {
  if (!query) return true;
  if ((agent.labels ?? []).some((label) => label.toLowerCase().includes(query)))
    return true;
  return [
    agent.name,
    agent.townName,
    agent.town,
    agent.roomName,
    agent.providerName,
    agent.provider,
    agent.model,
    agent.activity,
    agent.cwd,
    agent.sessionId,
    agent.worktreeBranch,
    agent.question,
    agent.lastMessage?.text,
    agent.description,
  ].some((value) => value?.toLowerCase().includes(query));
}

/** The time an agent sorts and shows by. */
export function agentSortTime(
  agent: Pick<OfficeAgent, "createdAt" | "lastActivityAt">,
  sortBy: AgentListSortBy,
): number {
  return sortBy === "created"
    ? agent.createdAt || agent.lastActivityAt
    : agent.lastActivityAt || agent.createdAt;
}

const collator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

function byName(a: OfficeAgent, b: OfficeAgent): number {
  return (
    collator.compare(a.name, b.name) ||
    collator.compare(a.townName, b.townName) ||
    (agentKey(a) < agentKey(b) ? -1 : agentKey(a) > agentKey(b) ? 1 : 0)
  );
}

export function compareAgents(
  a: OfficeAgent,
  b: OfficeAgent,
  sortBy: AgentListSortBy,
): number {
  switch (sortBy) {
    case "name":
      return byName(a, b);
    case "status":
      return (
        agentStatusRank(a.status) - agentStatusRank(b.status) ||
        agentSortTime(b, "activity") - agentSortTime(a, "activity") ||
        byName(a, b)
      );
    default:
      return (
        agentSortTime(b, sortBy) - agentSortTime(a, sortBy) || byName(a, b)
      );
  }
}

export type AgentListGroupKind = "pinned" | "town" | "room" | "status" | "all";

export interface AgentListGroup {
  key: string;
  kind: AgentListGroupKind;
  /** Empty for the single headerless group of an ungrouped list. */
  label: string;
  /** The town a town or room group is in. */
  town?: string;
  status?: AgentStatus;
  /** The newest sort time among the group's agents (0 when none have one). */
  time: number;
  agents: OfficeAgent[];
}

export const PINNED_AGENT_GROUP_KEY = "pinned";

export interface BuildAgentListGroupsOptions {
  groupBy: AgentListGroupBy;
  sortBy: AgentListSortBy;
  pinnedKeys?: ReadonlySet<string>;
}

/**
 * Split agents into the groups the list shows. Pinned agents lead in their
 * own group. Agents in every group follow the sort; status groups go from
 * most to least urgent, and town and room groups follow the sort too: by
 * newest member for the time sorts, by name, or by most urgent member.
 */
export function buildAgentListGroups(
  agents: readonly OfficeAgent[],
  options: BuildAgentListGroupsOptions,
): AgentListGroup[] {
  const { groupBy, sortBy, pinnedKeys } = options;
  const sorted = [...agents].sort((a, b) => compareAgents(a, b, sortBy));
  const timeSort: AgentListSortBy =
    sortBy === "created" ? "created" : "activity";
  const newest = (members: readonly OfficeAgent[]) =>
    members.reduce(
      (time, agent) => Math.max(time, agentSortTime(agent, timeSort)),
      0,
    );
  const pinned = pinnedKeys?.size
    ? sorted.filter((agent) => pinnedKeys.has(agentKey(agent)))
    : [];
  const rest = pinned.length
    ? sorted.filter((agent) => !pinnedKeys!.has(agentKey(agent)))
    : sorted;

  const groups: AgentListGroup[] = [];
  if (pinned.length)
    groups.push({
      key: PINNED_AGENT_GROUP_KEY,
      kind: "pinned",
      label: "Pinned",
      time: newest(pinned),
      agents: pinned,
    });

  if (groupBy === "none") {
    if (rest.length)
      groups.push({
        key: "all",
        kind: "all",
        label: "",
        time: newest(rest),
        agents: rest,
      });
    return groups;
  }

  if (groupBy === "status") {
    for (const status of AGENT_STATUS_ORDER) {
      const members = rest.filter((agent) => agent.status === status);
      if (members.length)
        groups.push({
          key: `status:${status}`,
          kind: "status",
          label: AGENT_STATUS_LABEL[status],
          status,
          time: newest(members),
          agents: members,
        });
    }
    return groups;
  }

  const towns = new Set(agents.map((agent) => agent.town));
  const buckets = new Map<string, AgentListGroup>();
  for (const agent of rest) {
    const key =
      groupBy === "town"
        ? `town:${agent.town}`
        : `room:${agent.town}/${agent.roomId}`;
    let group = buckets.get(key);
    if (!group) {
      const room = agent.roomName || (agent.roomId ? agent.roomId : "No room");
      group = {
        key,
        kind: groupBy,
        label:
          groupBy === "town"
            ? agent.townName
            : towns.size > 1
              ? `${room} · ${agent.townName}`
              : room,
        town: agent.town,
        time: 0,
        agents: [],
      };
      buckets.set(key, group);
    }
    group.agents.push(agent);
  }
  const keyed = [...buckets.values()].map((group) => ({
    ...group,
    time: newest(group.agents),
  }));
  const urgency = (group: AgentListGroup) =>
    Math.min(...group.agents.map((agent) => agentStatusRank(agent.status)));
  keyed.sort((a, b) => {
    const byLabel = collator.compare(a.label, b.label);
    if (sortBy === "name") return byLabel;
    if (sortBy === "status") return urgency(a) - urgency(b) || byLabel;
    return b.time - a.time || byLabel;
  });
  return [...groups, ...keyed];
}

export interface AgentStatusCounts {
  working: number;
  waiting: number;
  error: number;
}

export function countAgentStatuses(
  agents: readonly Pick<OfficeAgent, "status">[],
): AgentStatusCounts {
  const counts: AgentStatusCounts = { working: 0, waiting: 0, error: 0 };
  for (const agent of agents) {
    if (agent.status === "busy" || agent.status === "starting")
      counts.working += 1;
    else if (agent.status === "waiting") counts.waiting += 1;
    else if (agent.status === "error") counts.error += 1;
  }
  return counts;
}

/** The line under an agent's name: what it waits on, does, or last said. */
export function agentSubtitle(agent: OfficeAgent): string {
  if (agent.status === "waiting" && agent.question) return agent.question;
  if (agent.activity) return agent.activity;
  if (agent.lastMessage?.text)
    return agent.lastMessage.direction === "in" && agent.lastMessage.fromName
      ? `${agent.lastMessage.fromName}: ${agent.lastMessage.text}`
      : agent.lastMessage.text;
  return AGENT_STATUS_LABEL[agent.status];
}
