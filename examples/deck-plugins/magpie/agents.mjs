import { failure, projectPath, selectedModel } from "./gateway.mjs";

const preferenceKey = (home) => "preference/" + home.id;

export async function agentHome(ctx, origin) {
  const agents = ctx.get("codex-deck.agents");
  if (!ctx.home.isMain || !agents)
    throw failure(
      "service-unavailable",
      "Enable Agents in the main Codex home.",
    );
  const home = (await ctx.use("bridge").homes()).find(
    (item) => item.kind === "agent" && item.id === origin,
  );
  if (!home)
    throw failure(
      "not-found",
      "This agent home is unavailable. Choose it again.",
    );
  return { ...home, agents, agentId: origin.slice("agent:".length) };
}

function checkKey(home, key) {
  if (
    typeof key !== "string" ||
    !key.startsWith(encodeURIComponent(home.agentId) + "/") ||
    key.split("/").length !== 2 ||
    key.endsWith("/")
  )
    throw failure("invalid-input", "Open a session in this agent home first.");
}

async function session(home, key) {
  checkKey(home, key);
  const view = await home.agents.watch({ key, waitMs: 0 });
  if (view.missing || view.status === "closed") return null;
  if (view.agentId !== home.agentId || view.key !== key)
    throw failure(
      "conflict",
      "The selected agent session changed. Refresh Magpie.",
    );
  return view;
}

// Match the agent's *value*, never send a guessed prefixed ID. A bare ID
// can name a direct provider, so it needs explicit evidence of Magpie routing.
export function agentModels(view) {
  const option = view?.configOptions?.find(
    (item) =>
      item.type === "select" &&
      item.options?.length &&
      (item.category === "model" || item.id === "model"),
  );
  const current = option?.value ?? view?.models?.current ?? null;
  const choices = new Map();
  for (const row of option?.options ?? view?.models?.available ?? []) {
    if (typeof row.id !== "string" || !row.id) continue;
    // DeepSeek harness uses a JSON [provider, model] tuple as its value.
    if (row.id.startsWith("[")) {
      try {
        const pair = JSON.parse(row.id);
        if (
          Array.isArray(pair) &&
          pair.length === 2 &&
          String(pair[0]).toLowerCase() === "magpie" &&
          typeof pair[1] === "string"
        )
          choices.set(pair[1], row.id);
      } catch {
        /* The value may just be a name. */
      }
      continue;
    }
    const prefix = /^magpie[/:]/i.exec(row.id);
    const named =
      /\bmagpie\b/i.test(row.name ?? "") ||
      /\bmagpie\b/i.test(row.description ?? "");
    if (!prefix && !named) continue;
    const id = row.id.slice(prefix?.[0].length ?? 0);
    if (id && (!choices.has(id) || prefix)) choices.set(id, row.id);
  }
  return { configId: option?.id, current, choices };
}

function idle(view) {
  return (
    view?.status === "idle" && !view.permissions?.length && !view.queue?.length
  );
}

export async function inspectAgent(ctx, home, key) {
  const [entry, view] = await Promise.all([
    ctx.storage.get(preferenceKey(home)),
    key ? session(home, key) : null,
  ]);
  const { current, choices } = agentModels(view);
  const currentModel =
    [...choices].find(([, value]) => value === current)?.[0] ?? null;
  return {
    kind: "agent",
    origin: home.id,
    label: home.label,
    model: entry?.value.model ?? null,
    version: entry?.rev ?? null,
    open: Boolean(view),
    idle: idle(view),
    current,
    currentModel,
    available: [...choices.keys()],
    epoch: view?.epoch ?? null,
  };
}

export async function rememberAgent(ctx, home, params, signal) {
  const key = preferenceKey(home);
  if (params.model === null && !Number.isInteger(params.version))
    throw failure(
      "conflict",
      "Refresh this agent home before clearing the preference.",
    );
  if (params.model !== null)
    await selectedModel(ctx, "agent", params.model, signal);
  signal.throwIfAborted();
  // Keep the revision increasing across clear and reselect, even for stale tabs.
  await ctx.storage.set(
    key,
    { model: params.model },
    { ifRev: params.version ?? null },
  );
  return { model: params.model };
}

async function select(home, view, model) {
  if (!idle(view))
    throw failure(
      "busy",
      "Wait for an idle agent session with no queued messages or approvals.",
    );
  const { current, choices, configId } = agentModels(view);
  const value = choices.get(model);
  if (!value)
    throw failure(
      "not-permitted",
      "The agent does not offer this Magpie model. Check Agents in Magpie, then reopen the session.",
    );
  if (value === current) return;
  const key = view.key;
  const updated = configId
    ? await home.agents.setConfigOption({ key, configId, value })
    : await home.agents.setModel({ key, modelId: value });
  if (agentModels(updated).current !== value)
    throw failure(
      "conflict",
      "The agent did not confirm the selected model. Refresh Magpie.",
    );
}

export async function changeAgent(ctx, home, params, create, signal) {
  const { id } = await selectedModel(ctx, "agent", params.model, signal);
  if (!create) {
    const view = await session(home, params.threadId);
    if (
      !view ||
      view.epoch !== params.epoch ||
      agentModels(view).current !== params.current
    )
      throw failure(
        "conflict",
        "The agent or its current model changed. Refresh before switching.",
      );
    signal.throwIfAborted();
    await select(home, view, id);
    return { model: id };
  }
  const cwd = await projectPath(params.cwd);
  signal.throwIfAborted();
  const view = await home.agents.newSession({ agentId: home.agentId, cwd });
  signal.throwIfAborted();
  if (view.needsSignIn)
    throw failure(
      "not-permitted",
      "Sign in to this agent from its home first.",
    );
  checkKey(home, view.key);
  const result = { key: view.key, cwd: view.cwd, homeId: home.id };
  try {
    await select(home, view, id);
    return { ...result, model: id };
  } catch {
    // Keep the new empty session reachable if this agent has a different catalog.
    return {
      ...result,
      model: null,
      warning:
        "The new session opened but its agent did not confirm that Magpie model. Check the model before sending.",
    };
  }
}
