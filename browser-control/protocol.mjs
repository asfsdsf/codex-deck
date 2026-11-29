// @ts-check
// Shared constants and helpers of Codex Deck browser control: the bridge
// daemon (bridge.mjs), the MCP server (mcp.mjs), the Codex Deck plugin and the
// extension agree on these.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const BRIDGE_VERSION = "1.0.0";
export const BRIDGE_SERVICE = "codex-deck-browser-bridge";
export const BRIDGE_HOST = "127.0.0.1";
export const BRIDGE_PORT = Number(process.env.CODEX_DECK_BROWSER_PORT) || 17860;

/** The unpacked extension's id, fixed by the `key` in its manifest. */
export const EXTENSION_ID = "chmieadiakpljdbkbfhibpiojminjidg";
export const EXTENSION_ORIGIN = `chrome-extension://${EXTENSION_ID}`;

/** Extra extension origins (development builds with another key). */
export function allowedExtensionOrigins() {
  const extra = (process.env.CODEX_DECK_BROWSER_EXTRA_ORIGINS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter((value) => /^chrome-extension:\/\/[a-p]{32}$/.test(value));
  return [EXTENSION_ORIGIN, ...extra];
}

export function stateDir() {
  const directory =
    process.env.CODEX_DECK_BROWSER_STATE_DIR ??
    join(homedir(), ".codex-deck", "browser");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return directory;
}

export const tokenPath = () => join(stateDir(), "bridge-token");
export const deckInfoPath = () => join(stateDir(), "deck.json");
export const logPath = () => join(stateDir(), "bridge.log");

/** The secret MCP clients present to the bridge (created on first use, 0600). */
export function readOrCreateToken() {
  const path = tokenPath();
  if (existsSync(path)) {
    const token = readFileSync(path, "utf8").trim();
    if (token.length >= 32) return token;
  }
  const token = randomBytes(32).toString("hex");
  writeFileSync(path, `${token}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  return token;
}

/**
 * Where the side panel finds Codex Deck. Written by the Codex Deck plugin;
 * the bridge serves it to the extension in /status.
 * @returns {{ url?: string, defaultCwd?: string, updatedAt?: number } | null}
 */
export function readDeckInfo() {
  try {
    return JSON.parse(readFileSync(deckInfoPath(), "utf8"));
  } catch {
    return null;
  }
}

/** @param {{ url: string, defaultCwd?: string }} info */
export function writeDeckInfo(info) {
  writeFileSync(
    deckInfoPath(),
    `${JSON.stringify({ ...info, updatedAt: Date.now() }, null, 2)}\n`,
    { mode: 0o600 },
  );
}

/** The helper's switches (macOS): browser control can be turned off there. */
export function helperSettings() {
  const path = join(
    homedir(),
    "Library",
    "Application Support",
    "Codex Deck",
    "Computer Use",
    "settings.json",
  );
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return {};
  }
}

export function bridgeUrl(path = "") {
  return `http://${BRIDGE_HOST}:${BRIDGE_PORT}${path}`;
}

/** @returns {Promise<Record<string, any> | null>} the bridge status, or null when it is not ours/running */
export async function fetchBridgeStatus(timeoutMs = 1500) {
  try {
    const response = await fetch(bridgeUrl("/status"), {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    const status = await response.json();
    return status?.service === BRIDGE_SERVICE ? status : null;
  } catch {
    return null;
  }
}

export const bridgeScript = () =>
  join(dirname(fileURLToPath(import.meta.url)), "bridge.mjs");

/**
 * Starts the bridge daemon unless one already answers. Resolves with its status.
 * @param {{ timeoutMs?: number }} [options]
 */
export async function ensureBridge(options = {}) {
  const running = await fetchBridgeStatus();
  if (running) return running;
  const child = spawn(process.execPath, [bridgeScript()], {
    detached: true,
    stdio: "ignore",
    env: process.env,
  });
  child.unref();
  const deadline = Date.now() + (options.timeoutMs ?? 6000);
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    const status = await fetchBridgeStatus(800);
    if (status) return status;
  }
  throw new Error(
    `The Codex Deck browser bridge did not start on ${BRIDGE_HOST}:${BRIDGE_PORT}. See ${logPath()}.`,
  );
}
