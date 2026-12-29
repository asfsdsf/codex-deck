import { failure, projectPath, selectedModel } from "./gateway.mjs";
import { readProjectConfig, writeConfig } from "./codex-rpc.mjs";

const providerId = "magpie_deck";
const text = (value) => (typeof value === "string" && value ? value : null);
const backupKey = (ctx) => "codex/" + ctx.home.id;
const edit = (keyPath, value) => ({ keyPath, value, mergeStrategy: "replace" });

export function usesGateway(config, base) {
  const provider = config?.model_provider || "openai";
  const raw =
    provider === "openai"
      ? config?.openai_base_url
      : config?.model_providers?.[provider]?.base_url;
  if (!text(raw)) return false;
  try {
    const url = new URL(raw);
    if (url.hostname === "localhost") url.hostname = "127.0.0.1";
    const path = url.pathname.replace(/\/+$/, "");
    return (
      url.origin === base &&
      (path === "/v1" || path.endsWith("/backend-api/codex"))
    );
  } catch {
    return false;
  }
}

function provider(base) {
  return {
    name: "Magpie (Codex Deck)",
    base_url: base + "/v1",
    model_catalog_url: base + "/v1/codex/models",
    wire_api: "responses",
    supports_websockets: false,
    // Magpie's public loopback placeholder stops Deck's discovery fallback
    // from using the home's unrelated login or provider key.
    experimental_bearer_token: "magpie",
    http_headers: { "x-openai-actor-authorization": "magpie" },
  };
}

function fields(user) {
  return {
    model: text(user.model),
    model_provider: text(user.model_provider),
    model_reasoning_effort: text(user.model_reasoning_effort),
  };
}

function matches(saved, values) {
  return (
    saved &&
    Object.keys(values).every((key) => saved.applied[key] === values[key])
  );
}

async function readHome(ctx) {
  const { config, layers } = await ctx.use("codex").getConfigDiagnostics();
  const user = layers?.find(
    (layer) => layer.name?.type === "user" && !layer.name.profile,
  );
  if (
    !config ||
    !user?.version ||
    user.version === "Not reported" ||
    !user.config ||
    user.disabledReason
  )
    throw failure(
      "service-unavailable",
      "Codex could not read this home's settings. Check Config diagnostics and refresh.",
    );
  const values = fields(user.config);
  const backups = (await ctx.storage.get(backupKey(ctx)))?.value ?? [];
  // Selecting the original model again on an already connected home leaves
  // nothing to undo. Avoid offering an empty config/batchWrite.
  const undo = backups.find(
    (entry) => matches(entry, values) && !matches(entry, entry.before),
  );
  return { config, version: user.version, values, undo };
}

export async function inspectCodex(ctx, threadId) {
  const { config, version, values, undo } = await readHome(ctx);
  const connected = usesGateway(config, ctx.config.base);
  let projectConnected = connected;
  if (threadId && connected) {
    const project = await ctx
      .use("codex")
      .getConfigDiagnostics(threadId)
      .catch(() => null);
    if (project?.cwd && project.config)
      projectConnected = usesGateway(project.config, ctx.config.base);
  }
  return {
    kind: "codex",
    origin: ctx.home.id,
    label: ctx.home.label,
    model: text(config.model),
    provider: text(config.model_provider) || "openai",
    effort: values.model_reasoning_effort,
    version,
    connected,
    projectConnected,
    restore: undo
      ? { model: undo.before.model, provider: undo.before.model_provider }
      : null,
  };
}

function compatibleEffort(model, effort) {
  return effort && model.effort && !model.efforts.includes(effort)
    ? model.effort
    : effort;
}

// Resolve the exact destination again on click. A trusted project can override
// a home's provider, including for a path entered without an open thread.
export async function prepareSession(ctx, params, signal) {
  const cwd = await projectPath(params.cwd);
  const { config } = await readProjectConfig(ctx.home.path, cwd, signal);
  if (!config)
    throw failure("upstream", "Codex could not resolve project settings.");
  // An ordinary New action after a default change needs this project's real
  // settings even if it overrides the home or Magpie is no longer connected.
  const effort = text(config.model_reasoning_effort);
  if (params.model === undefined)
    return { cwd, model: text(config.model), effort };
  if (!usesGateway(config, ctx.config.base))
    throw failure(
      "conflict",
      "This project does not use the Magpie gateway. Check its provider and refresh.",
    );
  const model = await selectedModel(ctx, "codex", params.model, signal);
  return { cwd, model: model.id, effort: compatibleEffort(model, effort) };
}

// Change only the user's home defaults. Project settings and aliases owned by
// the Magpie application stay intact. No config paths come from the browser.
export function planSelection(state, model, base) {
  const { config, values, undo } = state;
  const edits = [];
  const applied = { ...values, model: model.id };
  if (!usesGateway(config, base)) {
    const existing = config.model_providers?.[providerId];
    if (existing) {
      if (
        existing.base_url !== base + "/v1" ||
        existing.wire_api !== "responses" ||
        existing.name !== provider(base).name
      )
        throw failure(
          "conflict",
          "This home already has a different magpie_deck provider. It was left unchanged.",
        );
    } else edits.push(edit("model_providers." + providerId, provider(base)));
    applied.model_provider = providerId;
  }
  // Use the pre-Magpie effort when possible after a second model switch.
  const before = undo?.before ?? values;
  const effort = before.model_reasoning_effort;
  applied.model_reasoning_effort = compatibleEffort(model, effort);
  for (const key of Object.keys(applied)) {
    if (values[key] !== applied[key]) edits.push(edit(key, applied[key]));
  }
  return { edits, record: { before, applied } };
}

export async function changeCodex(ctx, params, restore, signal) {
  const state = await readHome(ctx);
  if (params.version !== state.version)
    throw failure(
      "conflict",
      "This home changed. Refresh and review the new settings.",
    );
  const { values, undo, version } = state;
  let edits;
  if (restore) {
    if (!undo)
      throw failure(
        "conflict",
        "The current defaults no longer match the last Magpie selection.",
      );
    edits = Object.entries(undo.before)
      .filter(([key, value]) => values[key] !== value)
      .map(([key, value]) => edit(key, value));
    // Keep the provider entry. Threads created with it need it on resume.
  } else {
    const model = await selectedModel(ctx, "codex", params.model, signal);
    const plan = planSelection(state, model, ctx.config.base);
    edits = plan.edits;
    if (!edits.length) return { overridden: false };
    // Stage only the three scalar defaults before the write. A failed or
    // interrupted write still leaves a matching undo record for either state.
    await ctx.storage.set(backupKey(ctx), [
      plan.record,
      ...(undo ? [undo] : []),
    ]);
  }
  const result = await writeConfig(ctx.home.path, version, edits, signal);
  if (restore) await ctx.storage.delete(backupKey(ctx));
  return result;
}
