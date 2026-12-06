import http, { type IncomingMessage } from "node:http";
import { Readable, type Duplex } from "node:stream";
import type { Hono } from "hono";
import type { ServerType } from "@hono/node-server";
import { SPRITECUBBY_BASE_PATH } from "./types";

export interface OfficeProxyTarget {
  port: number;
  token: string;
}

const HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

function responseHeaders(source: http.IncomingHttpHeaders): Headers {
  const headers = new Headers();
  const hop = new Set([
    ...HOP_HEADERS,
    ...(source.connection ?? "").toLowerCase().split(/\s*,\s*/),
  ]);
  for (const [name, value] of Object.entries(source)) {
    // The proxy authenticates internally; office credentials never become Deck cookies.
    if (value === undefined || hop.has(name) || name === "set-cookie") continue;
    for (const item of Array.isArray(value) ? value : [value])
      headers.append(name, item);
  }
  return headers;
}

/** Validate the browser before replacing its authority with the loopback upstream. */
export function officeOriginAllowed(
  origin: string | null,
  host: string | null,
  site: string | null,
): boolean {
  if (site === "cross-site") return false;
  if (!origin) return true; // CLI requests and same-origin GETs can omit Origin.
  try {
    const url = new URL(origin);
    const authority = (value: string) =>
      value.toLowerCase().replace(/:(80|443)$/, "");
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      !!host &&
      authority(url.host) === authority(host)
    );
  } catch {
    return false;
  }
}

function upstreamHeaders(
  headers: Headers,
  target: OfficeProxyTarget,
): Record<string, string> {
  const result: Record<string, string> = {
    host: `127.0.0.1:${target.port}`,
    authorization: `Bearer ${target.token}`,
    origin: `http://127.0.0.1:${target.port}`,
  };
  // Do not forward Deck cookies, credentials, proxy headers or arbitrary hop headers.
  for (const name of [
    "content-type",
    "content-length",
    "accept",
    "accept-language",
    "range",
    "if-none-match",
    "if-modified-since",
    "sec-websocket-key",
    "sec-websocket-version",
    "sec-websocket-protocol",
    "sec-websocket-extensions",
  ]) {
    const value = headers.get(name);
    if (value !== null) result[name] = value;
  }
  return result;
}

/** One HTTP/WS entrypoint; the target is resolved afresh across office restarts. */
export function createOfficeProxy(options: {
  target: () => Promise<OfficeProxyTarget | null>;
  enabled?: () => boolean;
}) {
  const sockets = new Set<Duplex>();
  const requests = new Set<http.ClientRequest>();
  let disposed = false;
  const enabled = () => !disposed && (options.enabled?.() ?? true);
  const target = async () => (enabled() ? options.target() : null);
  const track = (request: http.ClientRequest) => {
    requests.add(request);
    request.once("close", () => requests.delete(request));
    request.setTimeout(30_000, () =>
      request.destroy(new Error("SpriteCubby timed out")),
    );
    return request;
  };
  const requestPath = (url: URL) => {
    // Token exchange is unnecessary and would put an office token in a browser cookie.
    url.searchParams.delete("token");
    return `${url.pathname}${url.search}`;
  };

  return {
    register(app: Hono) {
      app.all(SPRITECUBBY_BASE_PATH.slice(0, -1), (c) =>
        c.redirect(`${SPRITECUBBY_BASE_PATH}${new URL(c.req.url).search}`, 308),
      );
      app.all(`${SPRITECUBBY_BASE_PATH}*`, async (c) => {
        if (
          !officeOriginAllowed(
            c.req.header("origin") ?? null,
            c.req.header("host") ?? new URL(c.req.url).host,
            c.req.header("sec-fetch-site") ?? null,
          )
        )
          return c.text("Cross-origin office requests are not allowed", 403);
        try {
          const office = await target();
          if (!office)
            return c.text(
              "SpriteCubby is unavailable. Start it, or update and restart SpriteCubby to enable access through Codex Deck.",
              503,
            );
          return await new Promise<Response>((resolve, reject) => {
            const upstream = track(
              http.request(
                {
                  hostname: "127.0.0.1",
                  port: office.port,
                  path: requestPath(new URL(c.req.url)),
                  method: c.req.method,
                  headers: upstreamHeaders(c.req.raw.headers, office),
                },
                (response) => {
                  const status = response.statusCode ?? 502;
                  const noBody =
                    c.req.method === "HEAD" || status === 204 || status === 304;
                  if (noBody) response.resume();
                  resolve(
                    new Response(
                      noBody
                        ? null
                        : (Readable.toWeb(
                            response,
                          ) as ReadableStream<Uint8Array>),
                      { status, headers: responseHeaders(response.headers) },
                    ),
                  );
                },
              ),
            );
            const abort = () => upstream.destroy();
            c.req.raw.signal.addEventListener("abort", abort, { once: true });
            upstream.once("close", () =>
              c.req.raw.signal.removeEventListener("abort", abort),
            );
            upstream.once("error", reject);
            if (c.req.raw.body) {
              const body = Readable.fromWeb(
                c.req.raw.body as import("node:stream/web").ReadableStream,
              );
              body.on("error", (error) => upstream.destroy(error));
              upstream.on("close", () => body.destroy());
              body.pipe(upstream);
            } else upstream.end();
          });
        } catch {
          return c.text(
            "SpriteCubby could not be reached. It may be restarting; reload the office shortly.",
            502,
          );
        }
      });
    },
    attach(server: ServerType) {
      const upgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
        let url: URL;
        try {
          url = new URL(req.url ?? "/", "http://localhost");
        } catch {
          socket.destroy();
          return;
        }
        if (!url.pathname.startsWith(SPRITECUBBY_BASE_PATH)) {
          // Installing an upgrade listener disables Node's automatic refusal.
          // Leave other handlers their routes, but never strand an unowned socket.
          if (server.listenerCount("upgrade") === 1) socket.destroy();
          return;
        }
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
        socket.on("error", () => socket.destroy());
        const refuse = (status: number) =>
          socket.end(
            `HTTP/1.1 ${status} Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
          );
        if (url.pathname !== `${SPRITECUBBY_BASE_PATH}ws`) {
          refuse(404);
          return;
        }
        if (
          !officeOriginAllowed(
            req.headers.origin ?? null,
            req.headers.host ?? null,
            (req.headers["sec-fetch-site"] as string) ?? null,
          )
        ) {
          refuse(403);
          return;
        }
        void (async () => {
          const office = await target();
          if (socket.destroyed) return;
          if (!office) {
            refuse(503);
            return;
          }
          const headers = new Headers();
          for (const [name, value] of Object.entries(req.headers))
            if (typeof value === "string") headers.set(name, value);
          const upstream = track(
            http.request({
              hostname: "127.0.0.1",
              port: office.port,
              method: "GET",
              path: requestPath(url),
              headers: {
                ...upstreamHeaders(headers, office),
                connection: "Upgrade",
                upgrade: "websocket",
              },
            }),
          );
          socket.once("close", () => upstream.destroy());
          upstream.once("upgrade", (response, peer, peerHead) => {
            upstream.setTimeout(0);
            peer.setTimeout(0);
            sockets.add(peer);
            peer.once("close", () => {
              sockets.delete(peer);
              socket.destroy();
            });
            peer.on("error", () => socket.destroy());
            socket.once("close", () => peer.destroy());
            if (socket.destroyed) {
              peer.destroy();
              return;
            }
            const lines = [`HTTP/1.1 101 Switching Protocols`];
            for (const [name, value] of Object.entries(response.headers)) {
              if (value !== undefined && name !== "set-cookie")
                lines.push(
                  `${name}: ${Array.isArray(value) ? value.join(", ") : value}`,
                );
            }
            socket.write(`${lines.join("\r\n")}\r\n\r\n`);
            if (peerHead.length) socket.write(peerHead);
            if (head.length) peer.write(head);
            socket.pipe(peer).pipe(socket);
          });
          upstream.once("response", (response) => {
            response.resume();
            refuse(response.statusCode ?? 502);
          });
          upstream.once("error", () => {
            if (!socket.destroyed) refuse(502);
          });
          upstream.end();
        })().catch(() => {
          if (!socket.destroyed) refuse(502);
        });
      };
      server.on("upgrade", upgrade);
      return () => server.off("upgrade", upgrade);
    },
    close() {
      disposed = true;
      for (const request of requests) request.destroy();
      for (const socket of sockets) socket.destroy();
    },
  };
}
