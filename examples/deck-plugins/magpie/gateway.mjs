import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";

// Only the Deck machine talks to Magpie. No browser-provided URLs or keys.
export function failure(code, message) {
  return Object.assign(new Error(message), { code });
}

export function gatewayConfig(input) {
  const port = input?.port ?? 3425;
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw failure("invalid-input", "Magpie port must be between 1 and 65535.");
  return { base: new URL("http://127.0.0.1:" + port).origin };
}

export async function projectPath(input) {
  const cwd = cleanText(input);
  if (!isAbsolute(cwd) || !(await stat(cwd).catch(() => null))?.isDirectory())
    throw failure(
      "invalid-input",
      "Enter an existing, absolute project folder on the Deck machine.",
    );
  return cwd;
}

function cleanText(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function parseCatalog(body, kind) {
  const codex = kind === "codex";
  const rows = codex ? body?.models : body?.data;
  if (!Array.isArray(rows))
    throw failure(
      "upstream",
      "Magpie returned an unexpected model list. Check the gateway version.",
    );
  const models = new Map();
  for (const row of rows) {
    const id = cleanText(codex ? row?.slug : row?.id);
    if (
      !id ||
      id.length > 512 ||
      /[\u0000-\u001f\u007f]/.test(id) ||
      models.has(id)
    )
      continue;
    if (codex && (row.visibility === "hide" || row.supported_in_api === false))
      continue;
    const model = {
      id,
      label: cleanText(row.display_name) || cleanText(row.name) || id,
      provider: id.includes("/") ? id.split("/")[0] : cleanText(row.owned_by),
      context: Number.isSafeInteger(row.context_window)
        ? row.context_window
        : null,
    };
    if (codex) {
      const levels = Array.isArray(row.supported_reasoning_levels)
        ? row.supported_reasoning_levels
        : [];
      model.efforts = levels
        .map((item) => cleanText(item?.effort ?? item))
        .filter(Boolean);
      const effort = cleanText(row.default_reasoning_level);
      model.effort = model.efforts.includes(effort)
        ? effort
        : (model.efforts[0] ?? null);
    }
    models.set(id, model);
  }
  if (
    rows.length &&
    !models.size &&
    !rows.some((r) => cleanText(codex ? r?.slug : r?.id))
  )
    throw failure(
      "upstream",
      "Magpie returned models without usable identifiers.",
    );
  return [...models.values()];
}

export async function listModels(ctx, kind, signal) {
  const path = kind === "codex" ? "/v1/codex/models" : "/v1/models";
  let response;
  try {
    response = await ctx.http.fetch(ctx.config.base + path, {
      signal,
      timeoutMs: 8000,
      redirect: "error",
      headers: { Accept: "application/json" },
    });
  } catch (error) {
    if (["timeout", "canceled"].includes(error?.code)) throw error;
    throw failure(
      "upstream",
      "Start Magpie on " +
        ctx.config.base +
        " on the Deck machine, then refresh.",
    );
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw failure(
      "upstream",
      "Magpie returned HTTP " + response.status + ". Check the local gateway.",
    );
  }
  const data = await response.json().catch(() => null);
  return parseCatalog(data, kind);
}

// Always validate a selection against a fresh catalog before acting on it.
export async function selectedModel(ctx, kind, id, signal) {
  if (typeof id !== "string" || !id)
    throw failure("invalid-input", "Choose a Magpie model.");
  const model = (await listModels(ctx, kind, signal)).find(
    (item) => item.id === id,
  );
  if (!model)
    throw failure(
      "conflict",
      "This model is no longer in Magpie. Refresh and choose again.",
    );
  return model;
}
