import {
  changeAgent,
  inspectAgent,
  agentHome,
  rememberAgent,
} from "./agents.mjs";
import { changeCodex, inspectCodex, prepareSession } from "./codex.mjs";
import { failure, gatewayConfig, listModels } from "./gateway.mjs";

function kind(ctx, params) {
  if (params?.origin === ctx.home.id) return "codex";
  if (
    ctx.home.isMain &&
    typeof params?.origin === "string" &&
    /^agent:[A-Za-z0-9_-]{1,40}$/.test(params.origin)
  )
    return "agent";
  throw failure(
    "invalid-input",
    "Choose a Codex or agent home and reopen Magpie.",
  );
}

// Separate the operations of two tabs, even if they hit different Deck
// processes. The bounded lease also releases a claim after a crashed writer.
async function change(ctx, params, options, work) {
  const type = kind(ctx, params);
  const signal = options?.signal
    ? AbortSignal.any([ctx.signal, options.signal])
    : ctx.signal;
  const lock = "writing/" + (type === "codex" ? "codex/" : "") + params.origin;
  const previous = await ctx.storage.get(lock);
  if (previous && previous.value.until > Date.now())
    throw failure("busy", "Another change is in progress for this home.");
  // ACP can spend two minutes on startup, three opening the session and
  // another minute selecting a model. Short writes need a smaller window.
  const ttl = type === "agent" && params.create === true ? 420_000 : 90_000;
  const rev = await ctx.storage.set(
    lock,
    { until: Date.now() + ttl },
    { ifRev: previous?.rev ?? null },
  );
  let defaultsChanged = false;
  try {
    signal.throwIfAborted();
    const result = await work(type, signal);
    defaultsChanged = type === "codex";
    return result;
  } finally {
    await ctx.storage.set(lock, { until: 0 }, { ifRev: rev }).catch(() => {});
    ctx.ui.push("changed", { origin: params.origin, defaultsChanged });
  }
}

export default {
  inject: { required: ["codex", "bridge"], optional: ["codex-deck.agents"] },
  provides: ["magpie"],
  config: { parse: gatewayConfig },
  apply(ctx) {
    const service = {
      async catalog(params, call) {
        const type = kind(ctx, params);
        const models = await listModels(ctx, type, call?.signal);
        return { gateway: ctx.config.base, models };
      },
      async inspect(params) {
        if (kind(ctx, params) === "agent")
          return inspectAgent(
            ctx,
            await agentHome(ctx, params.origin),
            params.threadId,
          );
        const key = params.threadId;
        if (key != null && (typeof key !== "string" || key.includes("/")))
          throw failure("invalid-input", "Invalid Codex session.");
        return inspectCodex(ctx, key);
      },
      async prepareSession(params, call) {
        if (kind(ctx, params) !== "codex")
          throw failure("invalid-input", "Choose a Codex home.");
        return prepareSession(
          ctx,
          params,
          call?.signal
            ? AbortSignal.any([ctx.signal, call.signal])
            : ctx.signal,
        );
      },
      async setDefault(params, call) {
        return change(ctx, params, call, async (type, signal) => {
          if (type === "codex") return changeCodex(ctx, params, false, signal);
          return rememberAgent(
            ctx,
            await agentHome(ctx, params.origin),
            params,
            signal,
          );
        });
      },
      async restore(params, call) {
        return change(ctx, params, call, async (type, signal) => {
          if (type === "codex") return changeCodex(ctx, params, true, signal);
          return rememberAgent(
            ctx,
            await agentHome(ctx, params.origin),
            { ...params, model: null },
            signal,
          );
        });
      },
      async useAgentModel(params, call) {
        return change(ctx, params, call, async (type, signal) => {
          if (type !== "agent")
            throw failure("invalid-input", "Choose an agent home.");
          const home = await agentHome(ctx, params.origin);
          return changeAgent(ctx, home, params, params.create === true, signal);
        });
      },
    };
    ctx.provide("magpie", service, {
      expose: [
        "catalog",
        "inspect",
        "prepareSession",
        "setDefault",
        "restore",
        "useAgentModel",
      ],
    });
  },
};
