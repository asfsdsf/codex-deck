import assert from "node:assert/strict";
import test from "node:test";
import {
  AGENT_LIST_VIEW_STORAGE_KEY,
  DEFAULT_AGENT_LIST_VIEW_OPTIONS,
  agentSessionTarget,
  agentSubtitle,
  buildAgentListGroups,
  collectAgentLabels,
  countAgentStatuses,
  findSessionAgent,
  labelHue,
  matchesAgentLabel,
  matchesAgentQuery,
  matchesAgentShow,
  persistAgentListViewOptions,
  readAgentListViewOptions,
  readStoredKeys,
  togglePinnedKey,
} from "../../builtin-plugins/spritecubby/agents-model";
import { townAgents } from "../../builtin-plugins/spritecubby/server";
import type { OfficeAgent } from "../../builtin-plugins/spritecubby/types";

function agent(patch: Partial<OfficeAgent> & { id: string }): OfficeAgent {
  return {
    town: "default",
    townName: "Default",
    name: patch.id,
    provider: "codex",
    sessionId: `session-${patch.id}`,
    status: "idle",
    activity: "",
    cwd: "/work/app",
    providerName: "Codex CLI",
    homeId: "main",
    roomId: "app",
    roomName: "app",
    createdAt: 1_000,
    lastActivityAt: 1_000,
    model: "",
    description: "",
    labels: [],
    lastMessage: null,
    question: null,
    pendingMessages: 0,
    worktreeBranch: null,
    ownerPluginId: null,
    ...patch,
  };
}

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

test("agents group by town, newest activity first, with pinned agents leading", () => {
  const agents = [
    agent({ id: "ada", town: "north", townName: "North", lastActivityAt: 10 }),
    agent({ id: "bo", town: "south", townName: "South", lastActivityAt: 50 }),
    agent({ id: "cy", town: "north", townName: "North", lastActivityAt: 40 }),
    agent({ id: "di", town: "south", townName: "South", lastActivityAt: 5 }),
  ];
  const groups = buildAgentListGroups(agents, {
    groupBy: "town",
    sortBy: "activity",
    pinnedKeys: new Set(["south/di"]),
  });
  assert.deepEqual(
    groups.map((group) => [
      group.kind,
      group.label,
      group.agents.map((member) => member.id),
    ]),
    [
      ["pinned", "Pinned", ["di"]],
      ["town", "South", ["bo"]],
      ["town", "North", ["cy", "ada"]],
    ],
  );
  assert.equal(groups[1]!.town, "south");
  assert.equal(groups[1]!.time, 50);
});

test("sorting by name, creation and status orders agents and towns to match", () => {
  const agents = [
    agent({
      id: "a",
      name: "agent 10",
      town: "b",
      townName: "Beta",
      status: "busy",
      createdAt: 3,
    }),
    agent({
      id: "b",
      name: "agent 2",
      town: "b",
      townName: "Beta",
      status: "waiting",
      createdAt: 1,
    }),
    agent({
      id: "c",
      name: "Zed",
      town: "a",
      townName: "Alpha",
      status: "error",
      createdAt: 2,
    }),
  ];
  const order = (sortBy: "name" | "created" | "status") =>
    buildAgentListGroups(agents, { groupBy: "none", sortBy }).flatMap((group) =>
      group.agents.map((member) => member.name),
    );
  assert.deepEqual(order("name"), ["agent 2", "agent 10", "Zed"]);
  assert.deepEqual(order("created"), ["agent 10", "Zed", "agent 2"]);
  assert.deepEqual(order("status"), ["agent 2", "Zed", "agent 10"]);

  const townsByName = buildAgentListGroups(agents, {
    groupBy: "town",
    sortBy: "name",
  }).map((group) => group.label);
  assert.deepEqual(townsByName, ["Alpha", "Beta"]);
  const townsByStatus = buildAgentListGroups(agents, {
    groupBy: "town",
    sortBy: "status",
  }).map((group) => group.label);
  assert.deepEqual(
    townsByStatus,
    ["Beta", "Alpha"],
    "a waiting agent ranks first",
  );
});

test("room groups name the town once several towns are listed; status groups run most urgent first", () => {
  const agents = [
    agent({
      id: "a",
      town: "n",
      townName: "North",
      roomId: "r1",
      roomName: "api",
    }),
    agent({
      id: "b",
      town: "s",
      townName: "South",
      roomId: "r1",
      roomName: "api",
    }),
    agent({
      id: "c",
      town: "s",
      townName: "South",
      roomId: "",
      roomName: "",
      status: "busy",
    }),
  ];
  const rooms = buildAgentListGroups(agents, {
    groupBy: "room",
    sortBy: "name",
  });
  assert.deepEqual(
    rooms.map((group) => group.label),
    ["api · North", "api · South", "No room · South"],
  );
  const statuses = buildAgentListGroups(
    [...agents, agent({ id: "d", status: "waiting" })],
    { groupBy: "status", sortBy: "activity" },
  );
  assert.deepEqual(
    statuses.map((group) => [group.label, group.agents.length]),
    [
      ["Waiting for you", 1],
      ["Working", 1],
      ["Idle", 2],
    ],
  );
  assert.deepEqual(
    buildAgentListGroups(agents, { groupBy: "none", sortBy: "activity" }).map(
      (group) => [group.kind, group.label],
    ),
    [["all", ""]],
  );
});

test("filters match what a row and its card show", () => {
  const busy = agent({
    id: "a",
    status: "busy",
    model: "gpt-9",
    worktreeBranch: "feat/map",
    lastMessage: {
      text: "Shipped the parser",
      direction: "out",
      fromName: "a",
      at: 5,
    },
  });
  assert.ok(matchesAgentShow(busy, "working"));
  assert.ok(
    matchesAgentShow(agent({ id: "s", status: "starting" }), "working"),
  );
  assert.ok(!matchesAgentShow(busy, "waiting"));
  assert.ok(matchesAgentShow(agent({ id: "e", status: "error" }), "error"));
  for (const needle of ["gpt-9", "feat/map", "parser", "codex cli", "default"])
    assert.ok(matchesAgentQuery(busy, needle), needle);
  assert.ok(!matchesAgentQuery(busy, "nothing like it"));

  assert.deepEqual(
    countAgentStatuses([
      busy,
      agent({ id: "w", status: "waiting" }),
      agent({ id: "i" }),
    ]),
    { working: 1, waiting: 1, error: 0 },
  );
});

test("the subtitle prefers a question, then the activity, then the last message", () => {
  assert.equal(
    agentSubtitle(
      agent({
        id: "q",
        status: "waiting",
        question: "Which DB?",
        activity: "Asking",
      }),
    ),
    "Which DB?",
  );
  assert.equal(
    agentSubtitle(
      agent({ id: "b", status: "busy", activity: "Running tests" }),
    ),
    "Running tests",
  );
  assert.equal(
    agentSubtitle(
      agent({
        id: "i",
        lastMessage: {
          text: "Please review",
          direction: "in",
          fromName: "Lead",
          at: 1,
        },
      }),
    ),
    "Lead: Please review",
  );
  assert.equal(agentSubtitle(agent({ id: "x" })), "Idle");
});

test("view options and pins survive a reload and ignore bad stored values", () => {
  const storage = memoryStorage();
  assert.deepEqual(
    readAgentListViewOptions(storage),
    DEFAULT_AGENT_LIST_VIEW_OPTIONS,
  );
  persistAgentListViewOptions(
    {
      groupBy: "status",
      sortBy: "name",
      show: "waiting",
      density: "compact",
      town: "north",
      label: "Ticket lead",
    },
    storage,
  );
  assert.deepEqual(readAgentListViewOptions(storage), {
    groupBy: "status",
    sortBy: "name",
    show: "waiting",
    density: "compact",
    town: "north",
    label: "Ticket lead",
  });
  storage.setItem(
    AGENT_LIST_VIEW_STORAGE_KEY,
    JSON.stringify({ groupBy: "project", sortBy: 3, town: " ", label: 5 }),
  );
  assert.deepEqual(
    readAgentListViewOptions(storage),
    DEFAULT_AGENT_LIST_VIEW_OPTIONS,
  );
  storage.setItem(AGENT_LIST_VIEW_STORAGE_KEY, "{not json");
  assert.deepEqual(
    readAgentListViewOptions(storage),
    DEFAULT_AGENT_LIST_VIEW_OPTIONS,
  );

  storage.setItem("pins", JSON.stringify(["a/1", 7, "a/1", " b/2 "]));
  assert.deepEqual(readStoredKeys("pins", storage), ["a/1", "b/2"]);
  assert.deepEqual(togglePinnedKey(["a/1"], "b/2"), ["b/2", "a/1"]);
  assert.deepEqual(togglePinnedKey(["b/2", "a/1"], "b/2"), ["a/1"]);
});

test("a town's state becomes agents with room, times and shortened text", () => {
  const long = "word ".repeat(100);
  const agents = townAgents(
    { id: "north", name: "North" },
    {
      providers: [{ id: "codex", name: "Codex CLI · Codex Deck" }],
      rooms: [{ id: "r1", name: "api", cwd: "/work/api" }],
      characters: [
        {
          id: "c1",
          kind: "agent",
          name: "Ada",
          provider: "codex",
          sessionId: "t1",
          status: "waiting",
          activity: "",
          cwd: "/work/api",
          roomId: "r1",
          createdAt: 100,
          model: "gpt-9",
          description: long,
          lastMessage: { text: "hi", direction: "in", fromName: "Bo", at: 300 },
          question: { id: "q", text: "Which DB?", options: [], at: 400 },
          bubble: null,
          pendingMessages: 2,
          worktree: { branch: "feat/x", path: "/w", repository: "/r" },
          owner: { pluginId: "super-agents", localKey: "lead" },
          labels: [" Super   Agents ", 7, "", "Ticket lead", "x".repeat(41)],
        },
        { id: "r", kind: "robot", name: "Bot" },
        {
          id: "c2",
          name: "Cy",
          provider: "claude",
          status: "dancing",
          roomId: "gone",
        },
      ],
    },
    (raw) => (raw.provider === "codex" ? "main" : null),
  );
  assert.equal(agents.length, 2, "robots are not agents");
  const [ada, cy] = agents;
  assert.equal(ada!.providerName, "Codex CLI");
  assert.equal(ada!.roomName, "api");
  assert.equal(ada!.lastActivityAt, 400);
  assert.equal(ada!.question, "Which DB?");
  assert.equal(ada!.pendingMessages, 2);
  assert.equal(ada!.worktreeBranch, "feat/x");
  assert.equal(ada!.ownerPluginId, "super-agents");
  assert.equal(ada!.homeId, "main");
  assert.ok(ada!.description.length <= 280 && ada!.description.endsWith("…"));
  assert.deepEqual(ada!.lastMessage, {
    text: "hi",
    direction: "in",
    fromName: "Bo",
    at: 300,
  });
  assert.equal(cy!.status, "idle", "an unknown status reads as idle");
  assert.equal(cy!.roomName, "", "a room the town no longer has");
  assert.equal(cy!.createdAt, 0);
  assert.equal(cy!.lastMessage, null);
  assert.equal(cy!.homeId, null);
  assert.deepEqual(
    ada!.labels,
    ["Super Agents", "Ticket lead"],
    "labels are trimmed and anything the office would not keep is dropped",
  );
  assert.deepEqual(cy!.labels, [], "an office without labels gives none");
});

test("agents filter and search by label, ignoring case, and a label keeps one colour", () => {
  const lead = agent({ id: "lead", labels: ["Super Agents", "Ticket lead"] });
  const reviewer = agent({
    id: "reviewer",
    labels: ["super agents", "Reviewer"],
  });
  const plain = agent({ id: "plain" });
  assert.ok(matchesAgentLabel(lead, "TICKET  lead"));
  assert.ok(!matchesAgentLabel(plain, "Ticket lead"));
  assert.ok(
    matchesAgentLabel(plain, null),
    "no label filter keeps every agent",
  );
  assert.ok(matchesAgentQuery(reviewer, "review"));
  assert.ok(matchesAgentQuery(lead, "ticket"));
  assert.deepEqual(
    collectAgentLabels([lead, reviewer, plain]),
    ["Reviewer", "Super Agents", "Ticket lead"],
    "each label once, in its first spelling",
  );
  assert.equal(labelHue("Super Agents"), labelHue("super agents"));
  assert.ok(labelHue("Reviewer") >= 0 && labelHue("Reviewer") < 360);
  // SpriteCubby's own rule gives these hues; the chips match the office.
  assert.equal(labelHue("Review"), 145);
  assert.equal(labelHue("Ticket lead"), 241);
  assert.equal(labelHue("Super Agents"), 162);
});

test("an agent's session opens as a Codex thread in its Codex home, or by its key in its agent home", () => {
  assert.deepEqual(
    agentSessionTarget(agent({ id: "ada", sessionId: "thread-1" })),
    { threadId: "thread-1", homeId: "main", agentId: null },
  );
  assert.deepEqual(
    agentSessionTarget(
      agent({
        id: "dee",
        provider: "dsh",
        sessionId: "session-1",
        homeId: "agent:my dsh",
      }),
    ),
    {
      threadId: "my%20dsh/session-1",
      homeId: "agent:my dsh",
      agentId: "my dsh",
    },
  );
  assert.equal(
    agentSessionTarget(agent({ id: "new", sessionId: "pending-1" })),
    null,
    "no session yet",
  );
  assert.equal(
    agentSessionTarget(agent({ id: "away", provider: "dsh", homeId: null })),
    null,
    "none of Codex Deck's homes has it",
  );
});

test("the agent a page shows is matched by thread and Codex home, or by session key and agent home", () => {
  const agents = [
    agent({ id: "ada", sessionId: "same", homeId: "main" }),
    agent({ id: "bob", sessionId: "same", homeId: "work" }),
    agent({
      id: "dee",
      provider: "dsh",
      sessionId: "session-1",
      homeId: "agent:ds",
    }),
  ];
  assert.equal(
    findSessionAgent(agents, { threadId: "same", homeId: "work" })?.id,
    "bob",
  );
  assert.equal(
    findSessionAgent(agents, {
      threadId: "ds/session-1",
      homeId: "main",
      origin: "agent:ds",
    })?.id,
    "dee",
  );
  assert.equal(
    findSessionAgent(agents, { threadId: "session-1", homeId: "main" }),
    null,
    "an agent home's session is not a Codex thread",
  );
  assert.equal(
    findSessionAgent(agents, {
      threadId: "other/session-1",
      origin: "agent:other",
    }),
    null,
  );
  assert.equal(findSessionAgent(agents, { threadId: null }), null);
});
