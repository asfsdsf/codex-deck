import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export const ID = "magpie";
const SETTINGS_KEY = "settings";
const SECRET_KEY = "gateway-key";
const DEFAULT_BASE_URL = "http://127.0.0.1:3425";
const CODEX_CONFIG = "config.toml";
const LOCK_RETRIES = 30;
const LOCK_WAIT_MS = 100;
const originalGatewayKey = process.env.MAGPIE_API_KEY;
let pluginSetGatewayKey = false;

const fail = (code, message) => Object.assign(new Error(message), { code });

function cleanBaseUrl(value) {
  const raw = typeof value === "string" ? value.trim() : "";
  const candidate = raw || DEFAULT_BASE_URL;
  let url;
  try {
    url = new URL(candidate);
  } catch {
    throw fail("invalid-input", "Magpie URL must be a valid HTTP(S) URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw fail("invalid-input", "Magpie URL must use HTTP or HTTPS.");
  return url.toString().replace(/\/$/, "");
}

async function readSettings(storage) {
  const stored = (await storage.get(SETTINGS_KEY))?.value;
  return {
    baseUrl: cleanBaseUrl(stored?.baseUrl),
  };
}

function jsonString(value) {
  return JSON.stringify(value);
}

function setKeyInSection(lines, start, end, key, value) {
  const pattern = new RegExp(`^(\\s*)${key.replace(".", "\\.")}\\s*=`);
  for (let index = start; index < end; index += 1) {
    if (pattern.test(lines[index])) {
      lines[index] = `${key} = ${value}`;
      return;
    }
  }
  lines.splice(end, 0, `${key} = ${value}`);
}

function sectionStart(lines, name) {
  const pattern = new RegExp(`^\\s*\\[${name.replace(".", "\\.")}\\]\\s*$`);
  return lines.findIndex((line) => pattern.test(line));
}

function nextTable(lines, start) {
  for (let index = start + 1; index < lines.length; index += 1)
    if (/^\s*\[{1,2}.+\]{1,2}\s*$/.test(lines[index])) return index;
  return lines.length;
}

function updateCodexConfig(content, { model, baseUrl, hasGatewayKey }) {
  const lines = content ? content.replace(/\r\n/g, "\n").split("\n") : [];
  if (lines.length && lines.at(-1) === "") lines.pop();

  const rootEnd = lines.findIndex((line) => /^\s*\[{1,2}.+\]{1,2}\s*$/.test(line));
  const rootLimit = rootEnd === -1 ? lines.length : rootEnd;
  setKeyInSection(lines, 0, rootLimit, "model_provider", jsonString(ID));
  setKeyInSection(lines, 0, rootLimit, "model", jsonString(model));

  const providerStart = sectionStart(lines, "model_providers.magpie");
  if (providerStart === -1) {
    if (lines.length && lines.at(-1) !== "") lines.push("");
    lines.push("[model_providers.magpie]");
    lines.push(`name = ${jsonString(ID)}`);
    lines.push(`base_url = ${jsonString(`${baseUrl}/v1`)}`);
    lines.push(`model_catalog_url = ${jsonString(`${baseUrl}/v1/codex/models`)}`);
    if (hasGatewayKey) lines.push('env_key = "MAGPIE_API_KEY"');
    lines.push('wire_api = "responses"');
    lines.push("supports_websockets = false");
    lines.push('http_headers = { "x-openai-actor-authorization" = "magpie" }');
  } else {
    const end = nextTable(lines, providerStart);
    setKeyInSection(lines, providerStart + 1, end, "name", jsonString(ID));
    setKeyInSection(
      lines,
      providerStart + 1,
      end,
      "base_url",
      jsonString(`${baseUrl}/v1`),
    );
    setKeyInSection(
      lines,
      providerStart + 1,
      end,
      "model_catalog_url",
      jsonString(`${baseUrl}/v1/codex/models`),
    );
    if (hasGatewayKey)
      setKeyInSection(
        lines,
        providerStart + 1,
        end,
        "env_key",
        jsonString("MAGPIE_API_KEY"),
      );
    setKeyInSection(
      lines,
      providerStart + 1,
      end,
      "wire_api",
      jsonString("responses"),
    );
    setKeyInSection(
      lines,
      providerStart + 1,
      end,
      "supports_websockets",
      "false",
    );
    setKeyInSection(
      lines,
      providerStart + 1,
      end,
      "http_headers",
      '{ "x-openai-actor-authorization" = "magpie" }',
    );
  }
  return `${lines.join("\n")}\n`;
}

function configValue(content, key) {
  const match = content.match(new RegExp(`^\\s*${key}\\s*=\\s*["']([^"']*)["']`, "m"));
  return match?.[1] ?? null;
}

async function withConfigLock(configPath, work) {
  const lockPath = `${configPath}.codex-deck-magpie.lock`;
  await mkdir(dirname(lockPath), { recursive: true });
  let handle;
  for (let attempt = 0; attempt < LOCK_RETRIES; attempt += 1) {
    try {
      handle = await open(lockPath, "wx");
      break;
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      const lockAge = Date.now() - ((await stat(lockPath).catch(() => null))?.mtimeMs ?? Date.now());
      if (lockAge > 30_000) await rm(lockPath, { force: true });
      await new Promise((resolve) => setTimeout(resolve, LOCK_WAIT_MS));
    }
  }
  if (!handle) throw fail("busy", "The Codex config is being updated by another process.");
  try {
    return await work();
  } finally {
    await handle.close().catch(() => {});
    await rm(lockPath, { force: true }).catch(() => {});
  }
}

async function configureHome(ctx, settings, params) {
  const model = typeof params?.model === "string" ? params.model.trim() : "";
  if (!model) throw fail("invalid-input", "A Magpie model id is required.");
  const configPath = join(ctx.home.path, CODEX_CONFIG);
  const gatewayKey = await ctx.secrets.get(SECRET_KEY);
  await withConfigLock(configPath, async () => {
    const current = await readFile(configPath, "utf8").catch((error) => {
      if (error?.code === "ENOENT") return "";
      throw error;
    });
    const next = updateCodexConfig(current, {
      model,
      baseUrl: settings.baseUrl,
      hasGatewayKey: Boolean(gatewayKey),
    });
    const temporary = `${configPath}.codex-deck-magpie-${process.pid}-${Date.now()}.tmp`;
    await writeFile(temporary, next, { encoding: "utf8", mode: 0o600 });
    await rename(temporary, configPath);
  });
  ctx.ui.push("changed", { homeId: ctx.home.id, model });
  return { homeId: ctx.home.id, model, baseUrl: settings.baseUrl };
}

async function syncGatewayKey(ctx) {
  const key = await ctx.secrets.get(SECRET_KEY);
  if (key) {
    process.env.MAGPIE_API_KEY = key;
    pluginSetGatewayKey = true;
  } else if (pluginSetGatewayKey) {
    if (originalGatewayKey == null) delete process.env.MAGPIE_API_KEY;
    else process.env.MAGPIE_API_KEY = originalGatewayKey;
    pluginSetGatewayKey = false;
  }
}

function modelRows(payload) {
  const rows = Array.isArray(payload) ? payload : payload?.data ?? payload?.models ?? [];
  if (!Array.isArray(rows)) return [];
  return rows
    .map((row) => {
      if (typeof row === "string") return { id: row, name: row };
      const id = typeof row?.id === "string" ? row.id : "";
      return id ? { id, name: row.name || id, provider: row.provider || null } : null;
    })
    .filter(Boolean);
}

async function requestJson(ctx, settings, path) {
  const key = await ctx.secrets.get(SECRET_KEY);
  const headers = key ? { authorization: `Bearer ${key}` } : undefined;
  const response = await ctx.http.fetch(`${settings.baseUrl}${path}`, {
    headers,
    timeoutMs: 10_000,
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok)
    throw fail("magpie-unavailable", `Magpie returned HTTP ${response.status}.`);
  return payload;
}

async function currentConfig(ctx) {
  const content = await readFile(join(ctx.home.path, CODEX_CONFIG), "utf8").catch(() => "");
  return {
    modelProvider: configValue(content, "model_provider"),
    model: configValue(content, "model"),
  };
}

export default {
  provides: [ID],
  apply(ctx) {
    ctx.setTimeout(() => syncGatewayKey(ctx), 0);
    ctx.provide(
      ID,
      {
        async getSettings() {
          return {
            ...(await readSettings(ctx.storage)),
            hasApiKey: Boolean(await ctx.secrets.get(SECRET_KEY)),
          };
        },
        async saveSettings(params) {
          const baseUrl = cleanBaseUrl(params?.baseUrl);
          await ctx.storage.set(SETTINGS_KEY, { baseUrl });
          if (typeof params?.apiKey === "string" && params.apiKey.trim())
            await ctx.secrets.set(SECRET_KEY, params.apiKey.trim());
          if (params?.clearApiKey === true) await ctx.secrets.set(SECRET_KEY, null);
          await syncGatewayKey(ctx);
          ctx.ui.push("settings", { baseUrl });
          return {
            baseUrl,
            hasApiKey: Boolean(await ctx.secrets.get(SECRET_KEY)),
          };
        },
        async status() {
          const settings = await readSettings(ctx.storage);
          try {
            const payload = await requestJson(ctx, settings, "/v1/models");
            return { running: true, modelCount: modelRows(payload).length };
          } catch (error) {
            if (error?.code === "magpie-unavailable")
              return { running: false, modelCount: 0, message: error.message };
            throw error;
          }
        },
        async models() {
          const settings = await readSettings(ctx.storage);
          return modelRows(await requestJson(ctx, settings, "/v1/codex/models"));
        },
        currentConfig,
        async configure(params) {
          return configureHome(ctx, await readSettings(ctx.storage), params);
        },
      },
      {
        expose: [
          "getSettings",
          "saveSettings",
          "status",
          "models",
          "currentConfig",
          "configure",
        ],
      },
    );
  },
};
