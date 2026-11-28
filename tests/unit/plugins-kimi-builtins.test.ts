import assert from "node:assert/strict";
import { basename } from "node:path";
import test from "node:test";
import { __TEST_ONLY__ } from "../../api/codex-app-server";
import { isPluginError } from "../../api/plugins/errors";
import { createTestHarness } from "../../api/plugins/testing";
import {
  BROWSER_USE_PLUGIN_ID,
  browserUseServer,
} from "../../builtin-plugins/browser-use/server";
import { DECK_BUILTIN_PLUGINS } from "../../builtin-plugins/catalog";
import {
  COMPUTER_USE_PLUGIN_ID,
  computerUseServer,
} from "../../builtin-plugins/computer-use/server";
import {
  KimiHost,
  type CommandResult,
  type KimiSystem,
} from "../../builtin-plugins/kimi/kimi-cu";
import type {
  KimiBrowserStatus,
  KimiStatus,
} from "../../builtin-plugins/kimi/types";
import { builtinServerDefinitions } from "../../builtin-plugins/server";

const CLI = "/Applications/KimiCU.app/Contents/MacOS/kimi-cu";
const BRIDGE =
  "/Applications/KimiCU.app/Contents/Resources/webbridge/kimi-webbridge";

const OUTPUTS: Record<string, string> = {
  "kimi-cu service-status": "SMAppService status=1",
  "kimi-cu xpc-ping":
    "permissionStatus: accessibility=true screenRecording=true\nruntimeSocket: listening",
  "kimi-webbridge status":
    '{"addr":"127.0.0.1:10086","running":true,"extension_connected":true}',
  "scutil --get ComputerName": "Studio Mac",
};

function kimiHost(): KimiHost {
  const system: KimiSystem = {
    platform: "darwin",
    hostname: () => "studio",
    homedir: () => "/Users/test",
    env: {},
    async run(command, args): Promise<CommandResult> {
      const key = [basename(command), ...args].join(" ");
      return key in OUTPUTS
        ? { code: 0, stdout: OUTPUTS[key]!, stderr: "" }
        : { code: 1, stdout: "", stderr: `unexpected ${key}` };
    },
    launch() {
      throw new Error("No windows in these tests.");
    },
    isExecutable: async (path) => path === CLI || path === BRIDGE,
    exists: async (path) => path === "/Applications/Microsoft Edge.app",
    readFile: async () => '{"enabled_domains":["computer-use","browser-use"]}',
  };
  return new KimiHost(system);
}

function fakeCodex() {
  const servers: Record<string, Record<string, unknown>> = {};
  return {
    servers,
    service: {
      readMcpServerConfigs: async () => structuredClone(servers),
      writeMcpServerConfig: async (
        name: string,
        value: Record<string, unknown> | null,
      ) => {
        if (value) servers[name] = value;
        else delete servers[name];
      },
    },
  };
}

test("the Kimi built-ins are in the catalog with server definitions", () => {
  for (const id of [COMPUTER_USE_PLUGIN_ID, BROWSER_USE_PLUGIN_ID]) {
    const meta = DECK_BUILTIN_PLUGINS.find(
      (plugin) => plugin.manifest.id === id,
    );
    assert.ok(meta, id);
    assert.equal(meta.canDisable, true);
    assert.equal(meta.hasClient, true);
    assert.ok(builtinServerDefinitions()[id], `${id} has a server definition`);
  }
});

test("Computer use reports KimiCU and connects Codex for browsers", async (t) => {
  const codex = fakeCodex();
  const host = kimiHost();
  const harness = await createTestHarness(
    computerUseServer(() => host),
    {
      id: COMPUTER_USE_PLUGIN_ID,
      builtin: true,
      services: { codex: codex.service },
    },
  );
  t.after(() => harness.dispose());
  assert.equal(await harness.state(), "active");

  const status = (await harness.callExposed(
    COMPUTER_USE_PLUGIN_ID,
    "status",
  )) as KimiStatus;
  assert.equal(status.host, "Studio Mac");
  assert.equal(status.permissions.accessibility, true);
  assert.equal(status.features.browserUse, true);
  assert.equal(status.codex.connected, false);
  assert.equal(status.codex.configPath, `${harness.home.path}/config.toml`);

  await harness.callExposed(COMPUTER_USE_PLUGIN_ID, "connectCodex");
  assert.deepEqual(Object.keys(codex.servers), ["kimi-cu"]);
  const connected = (await harness.callExposed(
    COMPUTER_USE_PLUGIN_ID,
    "status",
  )) as KimiStatus;
  assert.equal(connected.codex.connected, true);

  await assert.rejects(
    harness.callExposed(COMPUTER_USE_PLUGIN_ID, "requestPermission", {
      kind: "camera",
    }),
    (error) => isPluginError(error) && error.code === "invalid-input",
  );

  await harness.callExposed(COMPUTER_USE_PLUGIN_ID, "disconnectCodex");
  assert.deepEqual(codex.servers, {});
});

test("Browser use reports the bridge, the extension and the browsers", async (t) => {
  const host = kimiHost();
  const harness = await createTestHarness(
    browserUseServer(() => host),
    {
      id: BROWSER_USE_PLUGIN_ID,
      builtin: true,
    },
  );
  t.after(() => harness.dispose());

  const status = (await harness.callExposed(
    BROWSER_USE_PLUGIN_ID,
    "status",
  )) as KimiBrowserStatus;
  assert.equal(status.bridge.running, true);
  assert.equal(status.bridge.extensionConnected, true);
  assert.deepEqual(
    status.browsers.map((browser) => [browser.id, browser.installed]),
    [
      ["chrome", false],
      ["edge", true],
    ],
  );
  // Without the `codex` service the page shows the connection as unavailable.
  assert.equal(status.codex.available, false);
  await assert.rejects(
    harness.callExposed(BROWSER_USE_PLUGIN_ID, "openExtensionStore", {
      browser: "safari",
    }),
    (error) => isPluginError(error) && error.code === "invalid-input",
  );
});

test("the app-server client reads and writes one MCP server table", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  const requests: Array<[string, unknown]> = [];
  (
    client as unknown as {
      request: (method: string, params: unknown) => Promise<unknown>;
    }
  ).request = async (method, params) => {
    requests.push([method, params]);
    if (method === "config/read")
      return {
        config: {
          mcp_servers: { "kimi-cu": { command: "/k" }, broken: "nope" },
        },
      };
    if (method === "config/value/write") return { status: "ok" };
    return {};
  };

  assert.deepEqual(await client.readMcpServerConfigs(), {
    "kimi-cu": { command: "/k" },
  });
  await client.writeMcpServerConfig("kimi-cu", null);
  assert.deepEqual(requests.slice(1), [
    [
      "config/value/write",
      { keyPath: "mcp_servers.kimi-cu", value: null, mergeStrategy: "replace" },
    ],
    ["config/mcpServer/reload", {}],
  ]);
  await assert.rejects(
    client.writeMcpServerConfig("a.b", { command: "x" }),
    /Invalid MCP server name/,
  );
});
