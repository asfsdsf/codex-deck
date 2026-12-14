import assert from "node:assert/strict";
import { test } from "node:test";
import { AcpConnection } from "../../builtin-plugins/agents/acp-connection";

// Answers the first request, then sends a notification and, after a second
// reply, another one, all in one write: the way a busy agent's output
// arrives in one read.
const AGENT = `
process.stdin.setEncoding("utf8");
let buffer = "";
const ids = [];
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let at; (at = buffer.indexOf("\\n")) >= 0; ) {
    ids.push(JSON.parse(buffer.slice(0, at)).id);
    buffer = buffer.slice(at + 1);
  }
  if (ids.length < 2) return;
  const line = (message) => JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n";
  process.stdout.write(
    line({ id: ids[0], result: { n: 1 } }) +
      line({ method: "session/update", params: { n: 1 } }) +
      line({ id: ids[1], result: { n: 2 } }) +
      line({ method: "session/update", params: { n: 2 } }),
  );
});
`;

test("lines after a reply are handled after the reply's handlers ran", async () => {
  const order: string[] = [];
  let updates = 0;
  let resolveUpdates: () => void = () => {};
  const bothUpdates = new Promise<void>((resolve) => {
    resolveUpdates = resolve;
  });
  const connection = new AcpConnection({
    command: process.execPath,
    args: ["-e", AGENT],
    env: process.env,
    cwd: process.cwd(),
    onNotification: (_method, params) => {
      order.push(`update ${(params as { n: number }).n}`);
      if (++updates === 2) resolveUpdates();
    },
    onRequest: async () => null,
    onExit: () => {},
  });
  try {
    // Handlers a few promise steps away, like the runtime's then/finally.
    const settle = (n: number) =>
      connection
        .request<{ n: number }>("session/prompt", { n })
        .then(async (result) => {
          await null;
          return result;
        })
        .finally(() => order.push(`reply ${n}`));
    await Promise.all([settle(1), settle(2), bothUpdates]);
    assert.deepEqual(order, ["reply 1", "update 1", "reply 2", "update 2"]);
  } finally {
    connection.close();
  }
});
