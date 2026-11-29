import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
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
  type LaunchedProcess,
} from "../../builtin-plugins/kimi/kimi-cu";
import type {
  KimiBrowserStatus,
  KimiStatus,
} from "../../builtin-plugins/kimi/types";
import {
  BrowserControl,
  stableNodePath,
} from "../../builtin-plugins/own/browser";
import { ComputerUseHelper } from "../../builtin-plugins/own/helper";
import type {
  BrowserControlStatus,
  ComputerUseStatus,
} from "../../builtin-plugins/own/types";
import { builtinServerDefinitions } from "../../builtin-plugins/server";

const HOME = "/Users/test";
const ROOT = "/opt/codex-deck";
const KIMI_CLI = "/Applications/KimiCU.app/Contents/MacOS/kimi-cu";
const KIMI_BRIDGE =
  "/Applications/KimiCU.app/Contents/Resources/webbridge/kimi-webbridge";
const HELPER = `${HOME}/Applications/Codex Deck Computer Use.app/Contents/MacOS/codex-deck-cu`;
const HELPER_PLIST = `${HOME}/Applications/Codex Deck Computer Use.app/Contents/Info.plist`;

interface FakeOptions {
  helperInstalled?: boolean;
  installedHash?: string;
  shippedHash?: string;
  swift?: boolean;
  helperStatus?: Record<string, unknown>;
  files?: string[];
  /** Whether the local signing identity exists, and how the installed app is signed. */
  signingIdentity?: boolean;
  installedSigning?: "local" | "adhoc";
}

const SIGNING_NAME = "Codex Deck Computer Use (local signing)";
const BUILD_SCRIPT = `node ${ROOT}/scripts/build-computer-use.mjs`;

/** A Mac with KimiCU and (optionally) the Codex Deck helper installed. */
function fakeSystem(options: FakeOptions = {}) {
  const runs: string[] = [];
  const launches: string[][] = [];
  const executables = new Set([
    KIMI_CLI,
    KIMI_BRIDGE,
    ...(options.helperInstalled ? [HELPER] : []),
  ]);
  const existing = new Set([
    "/Applications/Microsoft Edge.app",
    `${ROOT}/native/computer-use/Package.swift`,
    ...(options.files ?? []),
  ]);
  const outputs: Record<string, string> = {
    "kimi-cu service-status": "SMAppService status=1",
    "kimi-cu xpc-ping":
      "permissionStatus: accessibility=true screenRecording=true\nruntimeSocket: listening",
    "kimi-webbridge status":
      '{"addr":"127.0.0.1:10086","running":true,"extension_connected":true}',
    "scutil --get ComputerName": "Studio Mac",
    "xcrun --find swift": "/usr/bin/swift",
    [`plutil -extract CodexDeckSourceHash raw -o - ${HELPER_PLIST}`]:
      options.installedHash ?? "abc",
    [`plutil -extract CFBundleShortVersionString raw -o - ${HELPER_PLIST}`]:
      "1.0.0",
    [`node ${ROOT}/scripts/build-computer-use.mjs --hash`]: JSON.stringify({
      sourceHash: options.shippedHash ?? "abc",
    }),
    "codex-deck-cu status": JSON.stringify(
      options.helperStatus ?? {
        running: true,
        version: "1.0.0",
        permissions: { accessibility: true, screenRecording: false },
        settings: { computerUse: true, browser: true, showCursor: true },
      },
    ),
    'codex-deck-cu settings {"showCursor":false}': '{"running":true}',
    "codex-deck-cu check":
      '{"ok":true,"message":"Computer use is ready.","items":[{"id":"accessibility","label":"Accessibility permission","ok":true}]}',
    "codex-deck-cu guide": '{"shown":true}',
    [`${BUILD_SCRIPT} --signing-status`]: JSON.stringify({
      identity: options.signingIdentity ? "AB12" : null,
      name: SIGNING_NAME,
    }),
    [`${BUILD_SCRIPT} --setup-signing`]: JSON.stringify({
      identity: "AB12",
      created: true,
      name: SIGNING_NAME,
    }),
    [`codesign -d -r - ${HOME}/Applications/Codex Deck Computer Use.app`]:
      options.installedSigning === "local"
        ? 'designated => identifier "dev.codexdeck.computer-use" and certificate leaf = H"ab12"'
        : '# designated => cdhash H"0123"',
    [`codex-deck-cu panel --extension-dir ${ROOT}/dist/browser-extension --deck-url http://127.0.0.1:12001 --browser-setup`]:
      '{"shown":true}',
    "xcode-select --install": "",
  };
  const system: KimiSystem = {
    platform: "darwin",
    hostname: () => "studio",
    homedir: () => HOME,
    env: {},
    async run(command, args): Promise<CommandResult> {
      const key = [basename(command).replace(/^node.*$/, "node"), ...args].join(
        " ",
      );
      runs.push(key);
      if (key === "xcrun --find swift" && options.swift === false)
        return { code: 1, stdout: "", stderr: "no swift" };
      return key in outputs
        ? { code: 0, stdout: outputs[key]!, stderr: "" }
        : { code: 1, stdout: "", stderr: `unexpected ${key}` };
    },
    launch(command, args): LaunchedProcess {
      launches.push([basename(command), ...args]);
      let resolve!: (code: number | null) => void;
      const done = new Promise<number | null>((r) => (resolve = r));
      let running = true;
      return {
        done,
        output: () => "building…",
        running: () => running,
        kill: () => {
          running = false;
          resolve(null);
        },
      };
    },
    isExecutable: async (path) => executables.has(path),
    exists: async (path) => existing.has(path),
    readFile: async () => '{"enabled_domains":["computer-use","browser-use"]}',
  };
  return { system, runs, launches, outputs };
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

const rejectsWith = (promise: Promise<unknown>, code: string) =>
  assert.rejects(
    promise,
    (error) => isPluginError(error) && error.code === code,
  );

test("the computer and browser built-ins are in the catalog with server definitions", () => {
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

test("Computer use installs, connects and controls the open source helper", async (t) => {
  const { system, launches, runs, outputs } = fakeSystem({
    helperInstalled: true,
    installedHash: "old",
    shippedHash: "new",
  });
  const helper = new ComputerUseHelper(system, { root: ROOT });
  const codex = fakeCodex();
  const harness = await createTestHarness(
    computerUseServer({
      helper: () => helper,
      kimi: () => new KimiHost(system),
      deckUrl: () => "http://127.0.0.1:12001",
    }),
    {
      id: COMPUTER_USE_PLUGIN_ID,
      builtin: true,
      services: { codex: codex.service },
    },
  );
  t.after(() => harness.dispose());

  const status = (await harness.callExposed(
    COMPUTER_USE_PLUGIN_ID,
    "status",
  )) as ComputerUseStatus;
  assert.equal(status.host, "Studio Mac");
  assert.deepEqual(status.helper, {
    installed: true,
    appPath: `${HOME}/Applications/Codex Deck Computer Use.app`,
    version: "1.0.0",
    upToDate: false,
    canBuild: true,
    signing: "adhoc",
  });
  assert.deepEqual(status.signing, { identity: false, name: SIGNING_NAME });
  assert.deepEqual(status.service, { running: true, error: null });
  assert.deepEqual(status.permissions, {
    accessibility: true,
    screenRecording: false,
  });
  assert.deepEqual(status.switches, {
    computerUse: true,
    browser: true,
    showCursor: true,
  });
  assert.equal(status.codex.connected, false);

  // Set up signing creates the identity (only on the user's click); the next
  // status sees it, and the ad hoc helper then needs one update to use it.
  const signing = (await harness.callExposed(
    COMPUTER_USE_PLUGIN_ID,
    "setUpSigning",
  )) as { message: string };
  assert.match(signing.message, /Created .* login keychain/);
  assert.ok(runs.includes(`${BUILD_SCRIPT} --setup-signing`));
  outputs[`${BUILD_SCRIPT} --signing-status`] = JSON.stringify({
    identity: "AB12",
    name: SIGNING_NAME,
  });
  const signed = (await harness.callExposed(
    COMPUTER_USE_PLUGIN_ID,
    "status",
  )) as ComputerUseStatus;
  assert.equal(signed.signing.identity, true);
  assert.equal(signed.helper.signing, "adhoc");
  // After "Update and sign" the installed app carries the certificate.
  outputs[`codesign -d -r - ${HOME}/Applications/Codex Deck Computer Use.app`] =
    'designated => identifier "dev.codexdeck.computer-use" and certificate leaf = H"ab12"';
  helper.invalidate();
  assert.equal(
    (
      (await harness.callExposed(
        COMPUTER_USE_PLUGIN_ID,
        "status",
      )) as ComputerUseStatus
    ).helper.signing,
    "local",
  );

  await harness.callExposed(COMPUTER_USE_PLUGIN_ID, "connectCodex");
  assert.deepEqual(codex.servers["codex-deck-computer-use"], {
    command: HELPER,
    args: ["mcp"],
    startup_timeout_sec: 30,
  });

  await harness.callExposed(COMPUTER_USE_PLUGIN_ID, "setSwitch", {
    name: "showCursor",
    value: false,
  });
  assert.ok(runs.includes('codex-deck-cu settings {"showCursor":false}'));
  await assert.rejects(
    harness.callExposed(COMPUTER_USE_PLUGIN_ID, "setSwitch", {
      name: "danger",
      value: true,
    }),
    (error) => isPluginError(error) && error.code === "invalid-input",
  );

  const check = (await harness.callExposed(
    COMPUTER_USE_PLUGIN_ID,
    "check",
  )) as { ok: boolean };
  assert.equal(check.ok, true);

  await harness.callExposed(COMPUTER_USE_PLUGIN_ID, "install");
  assert.deepEqual(launches.at(-1)?.slice(1), [
    `${ROOT}/scripts/build-computer-use.mjs`,
    "--install",
  ]);
  const building = (await harness.callExposed(
    COMPUTER_USE_PLUGIN_ID,
    "status",
  )) as ComputerUseStatus;
  assert.equal(building.build.running, true);

  await harness.callExposed(COMPUTER_USE_PLUGIN_ID, "disconnectCodex");
  assert.deepEqual(codex.servers, {});

  // Kimi stays available as an alternative engine.
  const kimi = (await harness.callExposed(
    COMPUTER_USE_PLUGIN_ID,
    "kimi_status",
  )) as KimiStatus;
  assert.equal(kimi.app.installed, true);
  await harness.callExposed(COMPUTER_USE_PLUGIN_ID, "kimi_connectCodex");
  assert.ok(codex.servers["kimi-cu"]);
  const both = (await harness.callExposed(
    COMPUTER_USE_PLUGIN_ID,
    "status",
  )) as ComputerUseStatus;
  assert.equal(both.kimiConnected, true);
});

test("the helper reports what is missing before it is installed", async () => {
  const { system } = fakeSystem({ helperInstalled: false, swift: false });
  const helper = new ComputerUseHelper(system, { root: ROOT });
  const status = await helper.status(null, "/x");
  assert.equal(status.helper.installed, false);
  assert.equal(status.helper.canBuild, false);
  assert.equal(status.service.running, false);
  assert.equal(status.codex.available, false);
  await rejectsWith(helper.install(), "conflict");
  await rejectsWith(helper.openGuide(), "not-found");
  await rejectsWith(
    helper.connectCodex(fakeCodex().service, "/x"),
    "not-found",
  );
  assert.match(
    (await helper.installCommandLineTools()).message,
    /Command Line Tools/,
  );

  const linux = new ComputerUseHelper(
    { ...system, platform: "linux" },
    { root: ROOT },
  );
  const unsupported = await linux.status(null, "/x");
  assert.equal(unsupported.supported, false);
  await rejectsWith(linux.install(), "conflict");
});

test("Browser use reports the extension and bridge and connects the browser MCP server", async (t) => {
  const state = mkdtempSync(join(tmpdir(), "codex-deck-browser-test-"));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const { system, runs } = fakeSystem({
    helperInstalled: true,
    files: [
      `${ROOT}/dist/browser-extension/manifest.json`,
      `${ROOT}/node_modules/vite`,
    ],
  });
  // The Codex home this Codex Deck serves is the user's own ($CODEX_HOME).
  const codexHome = mkdtempSync(join(tmpdir(), "codex-deck-browser-home-"));
  t.after(() => rmSync(codexHome, { recursive: true, force: true }));
  system.env = { CODEX_DECK_BROWSER_STATE_DIR: state, CODEX_HOME: codexHome };
  const spawned: string[] = [];
  let bridgeUp = false;
  const control = new BrowserControl(system, {
    root: ROOT,
    fetchStatus: async () =>
      bridgeUp
        ? {
            service: "codex-deck-browser-bridge",
            running: true,
            extensionConnected: true,
            extensions: [{ browser: "Chrome", version: "1.0.0" }],
            browserControl: true,
          }
        : null,
    spawnBridge: (script) => {
      spawned.push(script);
      bridgeUp = true;
    },
  });
  const codex = fakeCodex();
  const harness = await createTestHarness(
    browserUseServer({
      control: () => control,
      helper: () => new ComputerUseHelper(system, { root: ROOT }),
      kimi: () => new KimiHost(system),
      deckUrl: () => "http://127.0.0.1:12001",
    }),
    {
      id: BROWSER_USE_PLUGIN_ID,
      builtin: true,
      services: { codex: codex.service },
      runner: false,
      // The user's own Codex home: only it speaks for the side panel.
      home: { path: codexHome },
    },
  );
  t.after(() => harness.dispose());

  const before = (await harness.callExposed(
    BROWSER_USE_PLUGIN_ID,
    "status",
  )) as BrowserControlStatus;
  assert.equal(before.host, "Studio Mac");
  assert.equal(before.deckUrl, "http://127.0.0.1:12001");
  assert.equal(before.extension.built, true);
  assert.equal(before.extension.canBuild, true);
  assert.equal(before.bridge.running, false);
  assert.deepEqual(
    before.browsers.map((browser) => [browser.id, browser.installed]),
    [
      ["chrome", false],
      ["edge", true],
    ],
  );
  // The side panel learns where Codex Deck is from deck.json (private to the user).
  const deck = JSON.parse(readFileSync(join(state, "deck.json"), "utf8"));
  assert.equal(deck.url, "http://127.0.0.1:12001");
  assert.equal(deck.defaultCwd, HOME);
  assert.equal(statSync(join(state, "deck.json")).mode & 0o777, 0o600);

  await harness.callExposed(BROWSER_USE_PLUGIN_ID, "connectCodex");
  assert.deepEqual(codex.servers["codex-deck-browser"], {
    command: stableNodePath(),
    args: [`${ROOT}/browser-control/mcp.mjs`],
    startup_timeout_sec: 20,
  });
  assert.deepEqual(
    spawned,
    [`${ROOT}/browser-control/bridge.mjs`],
    "connecting starts the bridge",
  );

  const after = (await harness.callExposed(
    BROWSER_USE_PLUGIN_ID,
    "status",
  )) as BrowserControlStatus;
  assert.equal(after.bridge.running, true);
  assert.equal(after.bridge.extensionConnected, true);
  assert.deepEqual(after.bridge.browsers, [
    { browser: "Chrome", version: "1.0.0" },
  ]);
  assert.equal(after.codex.connected, true);

  await assert.rejects(
    harness.callExposed(BROWSER_USE_PLUGIN_ID, "openExtensionsPage", {
      browser: "safari",
    }),
    (error) => isPluginError(error) && error.code === "invalid-input",
  );

  // The drag-and-drop guide opens the helper's panel on the setup step.
  const guide = (await harness.callExposed(
    BROWSER_USE_PLUGIN_ID,
    "openSetupGuide",
  )) as { message: string };
  assert.match(guide.message, /drag the folder/);
  assert.ok(runs.some((run) => run.endsWith("--browser-setup")));

  await harness.callExposed(BROWSER_USE_PLUGIN_ID, "disconnectCodex");
  assert.deepEqual(codex.servers, {});

  const kimi = (await harness.callExposed(
    BROWSER_USE_PLUGIN_ID,
    "kimi_status",
  )) as KimiBrowserStatus;
  assert.equal(kimi.bridge.extensionConnected, true);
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

test("a Codex Deck does not take the side panel from another one that is running", async (t) => {
  const state = mkdtempSync(join(tmpdir(), "codex-deck-deck-json-"));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const { system } = fakeSystem();
  system.env = { CODEX_DECK_BROWSER_STATE_DIR: state };
  const alive = new Set(["http://127.0.0.1:12001"]);
  const control = new BrowserControl(system, {
    root: ROOT,
    deckAlive: async (url) => alive.has(url),
  });
  const published = () =>
    JSON.parse(readFileSync(join(state, "deck.json"), "utf8")).url;

  // The user's Codex Deck publishes first.
  assert.equal(await control.publishDeck("http://127.0.0.1:12001"), true);
  // A dev server or a test run leaves it alone while it answers…
  assert.equal(await control.publishDeck("http://127.0.0.1:13182"), false);
  assert.equal(published(), "http://127.0.0.1:12001");
  // …refreshing its own entry is fine…
  assert.equal(await control.publishDeck("http://127.0.0.1:12001"), true);
  // …and once it has stopped, another Codex Deck takes over.
  alive.clear();
  assert.equal(await control.publishDeck("http://127.0.0.1:13182"), true);
  assert.equal(published(), "http://127.0.0.1:13182");

  // The installed daemon takes over from a dev server even while it answers.
  alive.add("http://127.0.0.1:13182");
  system.env = {
    CODEX_DECK_BROWSER_STATE_DIR: state,
    CODEX_DECK_DAEMON_MANAGED: "1",
  };
  assert.equal(await control.publishDeck("http://127.0.0.1:12001"), true);
  assert.equal(published(), "http://127.0.0.1:12001");
  // …but not from another daemon that still answers.
  alive.add("http://127.0.0.1:12001");
  assert.equal(await control.publishDeck("http://127.0.0.1:12002"), false);
});

test("only a Codex Deck on the user's own Codex home speaks for the side panel", () => {
  const { system } = fakeSystem();
  system.env = {};
  const control = new BrowserControl(system, { root: ROOT });
  assert.equal(control.isDefaultCodexHome(`${HOME}/.codex`), true);
  assert.equal(control.isDefaultCodexHome(`${HOME}/.codex/`), true);
  assert.equal(control.isDefaultCodexHome("/tmp/codex-deck-preview"), false);
  system.env = { CODEX_HOME: "/Users/test/homes/work" };
  assert.equal(control.isDefaultCodexHome("/Users/test/homes/work"), true);
  assert.equal(control.isDefaultCodexHome(`${HOME}/.codex`), false);
});

test("finds the local signing identity, trusted or not", async () => {
  const { findIdentityIn } =
    await import("../../scripts/build-computer-use.mjs");
  const listing = `
Policy: Code Signing
  Matching identities
  1) 1111111111111111111111111111111111111111 "Apple Development: someone (TEAM)"
  2) C8C82C90EC4A071644DF59E7D6BF1C26D55966EB "${SIGNING_NAME}" (CSSMERR_TP_NOT_TRUSTED)
     2 identities found

  Valid identities only
  1) 1111111111111111111111111111111111111111 "Apple Development: someone (TEAM)"
     1 valid identities found`;
  assert.equal(
    findIdentityIn(listing),
    "C8C82C90EC4A071644DF59E7D6BF1C26D55966EB",
  );
  assert.equal(findIdentityIn("     0 identities found"), null);
});

test("connects Codex through a Node.js link that survives upgrades", () => {
  const root = mkdtempSync(join(tmpdir(), "codex-deck-node-path-"));
  try {
    // Homebrew keeps each version in its own Cellar folder and links bin/node.
    const cellar = join(root, "Cellar", "node", "26.1.0", "bin");
    const bin = join(root, "bin");
    mkdirSync(cellar, { recursive: true });
    mkdirSync(bin);
    const versioned = join(cellar, "node");
    writeFileSync(versioned, "");
    symlinkSync(versioned, join(bin, "node"));
    assert.equal(stableNodePath(versioned, bin), join(bin, "node"));
    // No link to the running Node: keep its own path.
    assert.equal(stableNodePath(versioned, join(root, "missing")), versioned);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
