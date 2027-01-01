import { once } from "node:events";
import { createServer } from "node:http";
import { expect, type APIRequestContext } from "@playwright/test";

type Message = { role: string; content: string };

export async function provider(
  request: APIRequestContext,
  base: string,
  reply: (messages: Message[]) => string | Promise<string>,
) {
  const received: Message[][] = [];
  const settings: { model: string; effort?: string }[] = [];
  const server = createServer(async (req, res) => {
    if (req.method === "GET") {
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end('{"data":[{"id":"fixture"}]}');
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    const { messages, model, reasoning_effort } = JSON.parse(body);
    settings.push({ model, effort: reasoning_effort });
    received.push(messages);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [
          {
            finish_reason: "stop",
            message: { content: await reply(messages) },
          },
        ],
      }),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("No provider port.");
  const response = await request.post(base + "/api/codex-homes/providers", {
    data: {
      label: "Local test",
      url: "http://127.0.0.1:" + address.port + "/v1",
      model: "fixture",
      proxyMode: "off",
    },
  });
  expect(response.ok()).toBeTruthy();
  const { id } = await response.json();
  return { id: id as string, received, settings, close: () => server.close() };
}
