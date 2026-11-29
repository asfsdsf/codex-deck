#!/usr/bin/env node
// @ts-check
// The Codex Deck browser bridge: a small daemon on 127.0.0.1 that connects
// the Codex Deck Browser extension (WebSocket /extension, only from the
// pinned extension origin) with MCP servers and Codex Deck (WebSocket
// /client, with the token from ~/.codex-deck/browser/bridge-token).
//
// Clients send {id, method, params}; the bridge forwards them to the newest
// connected extension and routes the reply back. GET /status is public
// (no secrets) and answers the extension, the helper app and Codex Deck.
import { appendFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { WebSocketServer } from "ws";
import {
  allowedExtensionOrigins,
  BRIDGE_HOST,
  BRIDGE_PORT,
  BRIDGE_SERVICE,
  BRIDGE_VERSION,
  fetchBridgeStatus,
  helperSettings,
  logPath,
  readDeckInfo,
  readOrCreateToken,
  stateDir,
} from "./protocol.mjs";

const REQUEST_TIMEOUT_MS = 90_000;

/** @param {string} message */
function log(message) {
  try {
    appendFileSync(logPath(), `${new Date().toISOString()} ${message}\n`);
  } catch {
    // logging is best effort
  }
}

/**
 * @typedef {{ socket: import("ws").WebSocket, browser: string, version: string, connectedAt: number }} ExtensionPeer
 * @typedef {{ client: import("ws").WebSocket, clientId: number | string, timer: NodeJS.Timeout, peer: ExtensionPeer }} PendingRequest
 */

export function createBridge({ port = BRIDGE_PORT, host = BRIDGE_HOST } = {}) {
  const token = readOrCreateToken();
  const origins = new Set(allowedExtensionOrigins());
  /** @type {ExtensionPeer[]} */
  const extensions = [];
  /** @type {Map<number, PendingRequest>} */
  const pending = new Map();
  /** @type {Set<import("ws").WebSocket>} */
  const clients = new Set();
  let nextId = 1;
  const startedAt = Date.now();

  const primary = () => extensions.at(-1);

  function status() {
    const deck = readDeckInfo();
    return {
      service: BRIDGE_SERVICE,
      running: true,
      version: BRIDGE_VERSION,
      pid: process.pid,
      port,
      startedAt,
      extensionConnected: extensions.length > 0,
      extensions: extensions.map((peer) => ({
        browser: peer.browser,
        version: peer.version,
        connectedAt: peer.connectedAt,
      })),
      clients: clients.size,
      browserControl: helperSettings().browser !== false,
      deck: deck
        ? { url: deck.url ?? null, defaultCwd: deck.defaultCwd ?? null }
        : null,
    };
  }

  /**
   * Browsers may only read /status from the extension itself; other pages
   * (any website) are refused, so a page cannot probe or drive the bridge.
   * @param {string | undefined} origin
   */
  const originAllowed = (origin) => !origin || origins.has(origin);

  const server = createServer((request, response) => {
    const origin = request.headers.origin;
    if (!originAllowed(origin)) {
      response.writeHead(403).end();
      return;
    }
    if (origin) {
      response.setHeader("Access-Control-Allow-Origin", origin);
      response.setHeader("Vary", "Origin");
    }
    if (request.method === "OPTIONS") {
      response.setHeader("Access-Control-Allow-Methods", "GET");
      response.writeHead(204).end();
      return;
    }
    if (request.method === "GET" && request.url === "/status") {
      response.writeHead(200, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      response.end(JSON.stringify(status()));
      return;
    }
    response.writeHead(404).end();
  });

  const extensionServer = new WebSocketServer({
    noServer: true,
    maxPayload: 32 * 1024 * 1024,
  });
  const clientServer = new WebSocketServer({
    noServer: true,
    maxPayload: 4 * 1024 * 1024,
  });

  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url ?? "/", `http://${host}`);
    const origin = request.headers.origin;
    if (url.pathname === "/extension") {
      if (!origin || !origins.has(origin)) {
        log(`refused extension connection from origin ${origin ?? "(none)"}`);
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }
      extensionServer.handleUpgrade(request, socket, head, (ws) =>
        extensionServer.emit("connection", ws, request),
      );
      return;
    }
    if (url.pathname === "/client") {
      const presented =
        url.searchParams.get("token") ??
        request.headers.authorization?.replace(/^Bearer\s+/i, "") ??
        "";
      // Web pages never get the token, and they always send an Origin.
      if (origin && !origins.has(origin)) {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }
      if (presented !== token) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }
      clientServer.handleUpgrade(request, socket, head, (ws) =>
        clientServer.emit("connection", ws, request),
      );
      return;
    }
    socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
    socket.destroy();
  });

  /** @param {import("ws").WebSocket} socket @param {object} message */
  const send = (socket, message) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  };

  extensionServer.on("connection", (socket) => {
    /** @type {ExtensionPeer} */
    const peer = {
      socket,
      browser: "Browser",
      version: "?",
      connectedAt: Date.now(),
    };
    extensions.push(peer);
    log(`extension connected (${extensions.length} total)`);
    socket.on("message", (raw) => {
      let message;
      try {
        message = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (message.type === "hello") {
        peer.browser = String(message.browser ?? "Browser").slice(0, 40);
        peer.version = String(message.version ?? "?").slice(0, 20);
        send(socket, { type: "welcome", version: BRIDGE_VERSION });
        return;
      }
      if (message.type === "ping") {
        send(socket, { type: "pong" });
        return;
      }
      if (message.type === "response" && typeof message.id === "number") {
        const request = pending.get(message.id);
        if (!request) return;
        pending.delete(message.id);
        clearTimeout(request.timer);
        send(request.client, {
          id: request.clientId,
          ...(message.error
            ? { error: message.error }
            : { result: message.result }),
        });
        return;
      }
      if (message.type === "event") {
        for (const client of clients)
          send(client, { event: message.event, data: message.data });
      }
    });
    socket.on("close", () => {
      const index = extensions.indexOf(peer);
      if (index >= 0) extensions.splice(index, 1);
      log(`extension disconnected (${extensions.length} left)`);
      for (const [id, request] of pending) {
        if (request.peer === peer) {
          clearTimeout(request.timer);
          pending.delete(id);
          send(request.client, {
            id: request.clientId,
            error: {
              code: "unavailable",
              message: "The browser extension disconnected.",
            },
          });
        }
      }
    });
  });

  clientServer.on("connection", (socket) => {
    clients.add(socket);
    socket.on("close", () => clients.delete(socket));
    socket.on("message", (raw) => {
      let message;
      try {
        message = JSON.parse(String(raw));
      } catch {
        return;
      }
      const clientId = message.id;
      if (message.method === "status") {
        send(socket, { id: clientId, result: status() });
        return;
      }
      if (helperSettings().browser === false) {
        send(socket, {
          id: clientId,
          error: {
            code: "disabled",
            message:
              "Browser control is switched off in Codex Deck Computer Use. Ask the user to turn on Browser.",
          },
        });
        return;
      }
      const peer = primary();
      if (!peer) {
        send(socket, {
          id: clientId,
          error: {
            code: "unavailable",
            message:
              "No browser is connected. Ask the user to open Chrome or Edge with the Codex Deck Browser extension (Codex Deck → Settings → Browser use).",
          },
        });
        return;
      }
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        send(socket, {
          id: clientId,
          error: {
            code: "timeout",
            message: "The browser did not answer in time.",
          },
        });
      }, REQUEST_TIMEOUT_MS);
      pending.set(id, { client: socket, clientId, timer, peer });
      send(peer.socket, {
        type: "request",
        id,
        method: message.method,
        params: message.params ?? {},
      });
    });
  });

  return {
    server,
    status,
    /** @returns {Promise<void>} */
    listen() {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
          server.off("error", reject);
          resolve();
        });
      });
    },
    close() {
      for (const peer of extensions) peer.socket.close();
      for (const client of clients) client.close();
      extensionServer.close();
      clientServer.close();
      server.close();
    },
  };
}

async function main() {
  const bridge = createBridge();
  try {
    await bridge.listen();
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "EADDRINUSE") {
      const existing = await fetchBridgeStatus();
      if (existing) process.exit(0); // another bridge already serves
    }
    log(
      `failed to listen: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }
  writeFileSync(
    join(stateDir(), "bridge.json"),
    `${JSON.stringify({ pid: process.pid, port: BRIDGE_PORT, version: BRIDGE_VERSION, startedAt: Date.now() })}\n`,
  );
  log(`listening on ${BRIDGE_HOST}:${BRIDGE_PORT} (pid ${process.pid})`);
  const stop = () => {
    bridge.close();
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  void main();
}
