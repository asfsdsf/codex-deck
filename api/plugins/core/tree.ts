/**
 * `sessions.tree`: the sub-agent family of a thread. The state DB's
 * `thread_spawn_edges` is the source; without it (no `node:sqlite`, no DB,
 * an unindexed thread) the app-server's thread summaries supply parent ids.
 */
import type { DatabaseSync } from "node:sqlite";
import type { CodexAppServerClientFacade } from "../../codex-app-server";
import { tableColumns, timeMs, withStateDb } from "./state-db";
import type { SessionTree, SessionTreeNode } from "./types";

export const MAX_TREE_NODES = 512;
const MAX_TREE_DEPTH = 64;
const MAX_TITLE = 200;
const DETAIL_BATCH = 200;

const THREAD_COLUMNS = [
  "name",
  "title",
  "cwd",
  "agent_nickname",
  "agent_role",
  "created_at",
  "created_at_ms",
  "updated_at",
  "updated_at_ms",
] as const;

type Row = Record<string, unknown>;

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value : null;

const title = (...values: unknown[]): string | null => {
  const value = values.map(text).find(Boolean);
  return value ? value.slice(0, MAX_TITLE) : null;
};

function node(
  threadId: string,
  parentThreadId: string | null,
  depth: number,
  status: string | null,
): SessionTreeNode {
  return {
    threadId,
    parentThreadId,
    depth,
    nickname: null,
    role: null,
    status,
    title: null,
    cwd: null,
    createdAt: null,
    updatedAt: null,
  };
}

/** Breadth-first from the root over a child list; cycle-safe and bounded. */
function walk(
  rootThreadId: string,
  children: Map<string, Array<{ threadId: string; status: string | null }>>,
  rootStatus: string | null,
): SessionTreeNode[] {
  const nodes = [node(rootThreadId, null, 0, rootStatus)];
  const seen = new Set([rootThreadId]);
  for (let index = 0; index < nodes.length; index++) {
    const parent = nodes[index];
    if (parent.depth >= MAX_TREE_DEPTH) continue;
    for (const child of children.get(parent.threadId) ?? []) {
      if (seen.has(child.threadId)) continue;
      if (nodes.length >= MAX_TREE_NODES) return nodes;
      seen.add(child.threadId);
      nodes.push(
        node(child.threadId, parent.threadId, parent.depth + 1, child.status),
      );
    }
  }
  return nodes;
}

function fromStateDb(db: DatabaseSync, threadId: string): SessionTree | null {
  const threadColumns = tableColumns(db, "threads");
  if (!tableColumns(db, "thread_spawn_edges").has("child_thread_id"))
    return null;
  const parentOf = db.prepare(
    "SELECT parent_thread_id AS parent, status FROM thread_spawn_edges WHERE child_thread_id = ?",
  );
  let rootThreadId = threadId;
  const ancestors = new Set([threadId]);
  for (let hop = 0; hop < MAX_TREE_DEPTH; hop++) {
    const parent = text(
      (parentOf.get(rootThreadId) as Row | undefined)?.parent,
    );
    if (!parent || ancestors.has(parent)) break;
    ancestors.add(parent);
    rootThreadId = parent;
  }
  const edges = db
    .prepare(
      `WITH RECURSIVE kin(id, depth) AS (
         SELECT ?, 0
         UNION
         SELECT e.child_thread_id, kin.depth + 1
         FROM thread_spawn_edges e JOIN kin ON e.parent_thread_id = kin.id
         WHERE kin.depth < ${MAX_TREE_DEPTH}
       )
       SELECT e.parent_thread_id AS parent, e.child_thread_id AS child, e.status AS status
       FROM thread_spawn_edges e
       WHERE e.parent_thread_id IN (SELECT id FROM kin)
       LIMIT ${MAX_TREE_NODES * 4}`,
    )
    .all(rootThreadId) as Row[];
  const children = new Map<
    string,
    Array<{ threadId: string; status: string | null }>
  >();
  for (const edge of edges) {
    const parent = text(edge.parent);
    const child = text(edge.child);
    if (!parent || !child) continue;
    const list = children.get(parent) ?? [];
    list.push({ threadId: child, status: text(edge.status) });
    children.set(parent, list);
  }
  const rootStatus = text(
    (parentOf.get(rootThreadId) as Row | undefined)?.status,
  );
  const members = walk(rootThreadId, children, rootStatus);

  const details = new Map<string, Partial<SessionTreeNode>>();
  if (threadColumns.has("id")) {
    const columns = THREAD_COLUMNS.map((column) =>
      threadColumns.has(column) ? column : `NULL AS ${column}`,
    ).join(", ");
    for (let offset = 0; offset < members.length; offset += DETAIL_BATCH) {
      const ids = members
        .slice(offset, offset + DETAIL_BATCH)
        .map((entry) => entry.threadId);
      const rows = db
        .prepare(
          `SELECT id, ${columns} FROM threads WHERE id IN (${ids.map(() => "?").join(", ")})`,
        )
        .all(...ids) as Row[];
      for (const row of rows)
        details.set(String(row.id), {
          nickname: text(row.agent_nickname),
          role: text(row.agent_role),
          title: title(row.name, row.title),
          cwd: text(row.cwd),
          createdAt: timeMs(row.created_at_ms) ?? timeMs(row.created_at),
          updatedAt: timeMs(row.updated_at_ms) ?? timeMs(row.updated_at),
        });
    }
  }
  // An unknown thread with no edges: the DB knows nothing about it.
  if (!details.has(threadId) && members.length === 1) return null;
  // Siblings in spawn order.
  const created = (id: string) =>
    details.get(id)?.createdAt ?? Number.MAX_SAFE_INTEGER;
  for (const list of children.values())
    list.sort(
      (left, right) =>
        created(left.threadId) - created(right.threadId) ||
        left.threadId.localeCompare(right.threadId),
    );
  const nodes = walk(rootThreadId, children, rootStatus);
  for (const entry of nodes) Object.assign(entry, details.get(entry.threadId));
  return { rootThreadId, nodes };
}

type Summary = NonNullable<
  Awaited<
    ReturnType<NonNullable<CodexAppServerClientFacade["getThreadSummary"]>>
  >
>;

/** Parent ids from the app-server's thread summaries. */
async function fromSummaries(
  facade: Partial<CodexAppServerClientFacade>,
  threadId: string,
): Promise<SessionTree> {
  const summaries = new Map<string, Summary>();
  const summary = async (id: string) => {
    if (summaries.has(id)) return summaries.get(id)!;
    const value = await Promise.resolve(facade.getThreadSummary?.(id)).catch(
      () => undefined,
    );
    if (value?.threadId) summaries.set(value.threadId, value);
    return value ?? null;
  };
  let rootThreadId = threadId;
  const ancestors = new Set([threadId]);
  for (let hop = 0; hop < MAX_TREE_DEPTH; hop++) {
    const parent = text((await summary(rootThreadId))?.parentThreadId);
    if (!parent || ancestors.has(parent)) break;
    ancestors.add(parent);
    rootThreadId = parent;
  }
  await summary(rootThreadId);
  for (const descendant of (await Promise.resolve(
    facade.listAgentThreads?.(rootThreadId),
  ).catch(() => undefined)) ?? [])
    if (descendant?.threadId && !summaries.has(descendant.threadId))
      summaries.set(descendant.threadId, descendant);

  const children = new Map<
    string,
    Array<{ threadId: string; status: string | null }>
  >();
  for (const value of summaries.values()) {
    const parent = text(value.parentThreadId);
    if (!parent || value.threadId === rootThreadId) continue;
    const list = children.get(parent) ?? [];
    list.push({ threadId: value.threadId, status: null });
    children.set(parent, list);
  }
  const nodes = walk(rootThreadId, children, null);
  for (const entry of nodes) {
    const value = summaries.get(entry.threadId);
    if (!value) continue;
    entry.nickname = text(value.agentNickname);
    entry.role = text(value.agentRole);
    entry.title = title(value.name, value.preview);
    entry.cwd = text(value.cwd);
    entry.updatedAt = timeMs(value.updatedAt);
  }
  return { rootThreadId, nodes };
}

export async function readTree(
  home: string,
  threadId: string,
  facade: () => Partial<CodexAppServerClientFacade>,
): Promise<SessionTree> {
  const indexed = await withStateDb(home, (db) => fromStateDb(db, threadId));
  if (indexed) return indexed;
  let current: Partial<CodexAppServerClientFacade>;
  try {
    current = facade();
  } catch {
    return { rootThreadId: threadId, nodes: [node(threadId, null, 0, null)] };
  }
  return fromSummaries(current, threadId);
}
