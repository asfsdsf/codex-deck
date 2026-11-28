import assert from "node:assert/strict";
import { basename } from "node:path";
import test from "node:test";
import { isPluginError } from "../../api/plugins/errors";
import {
  findKimiMcpServers,
  KIMI_MCP_ARGS,
  KimiHost,
  kimiMcpServerEntry,
  kimiPaths,
  parseBridgeStatus,
  parseFeatureSwitches,
  parseHealthCheck,
  parsePermissionStatus,
  parseRuntimeSocket,
  parseServiceState,
  SYSTEM_SETTINGS_URLS,
  type CommandResult,
  type KimiSystem,
  type LaunchedProcess,
} from "../../builtin-plugins/kimi/kimi-cu";
import { KIMI_INSTALL_COMMAND } from "../../builtin-plugins/kimi/types";

const APP = "/Applications/KimiCU.app";
const CLI = `${APP}/Contents/MacOS/kimi-cu`;
const LAUNCHER = `${APP}/Contents/Resources/kimi-cu-mcp`;
const BRIDGE = `${APP}/Contents/Resources/webbridge/kimi-webbridge`;

const ok = (stdout: string): CommandResult => ({ code: 0, stdout, stderr: "" });

interface FakeLaunch {
  command: string;
  args: string[];
  finish(code: number | null, output?: string): void;
}

/** A Mac with KimiCU installed, answering the CLI like KimiCU 0.7.7 does. */
function fakeSystem(
  options: {
    platform?: NodeJS.Platform;
    installed?: boolean;
    files?: Record<string, string>;
    apps?: string[];
    outputs?: Record<string, CommandResult>;
  } = {},
) {
  const runs: string[] = [];
  const launches: FakeLaunch[] = [];
  const executables = new Set(options.installed === false ? [] : [CLI, BRIDGE]);
  const outputs: Record<string, CommandResult> = {
    "plutil -extract CFBundleShortVersionString raw -o - /Applications/KimiCU.app/Contents/Info.plist":
      ok("0.7.7\n"),
    "scutil --get ComputerName": ok("Studio Mac\n"),
    "kimi-cu service-status": ok(
      "SMAppService status=1 (1=enabled,2=requiresApproval,3=notFound,0=notRegistered); fallback plist exists=false\n",
    ),
    "kimi-cu xpc-ping": ok(
      "permissionStatus: accessibility=true screenRecording=false\nruntimeSocket: listening\n",
    ),
    "kimi-webbridge status": ok('{"addr":"127.0.0.1:10086","running":false}\n'),
    ...options.outputs,
  };
  const system: KimiSystem = {
    platform: options.platform ?? "darwin",
    hostname: () => "192.168.5.25",
    homedir: () => "/Users/test",
    env: {},
    async run(command, args) {
      const key = [basename(command), ...args].join(" ");
      runs.push(key);
      if (basename(command) === "open" && !(key in outputs)) return ok("");
      return (
        outputs[key] ?? { code: 1, stdout: "", stderr: `unexpected ${key}` }
      );
    },
    launch(command, args) {
      let output = "";
      let running = true;
      let resolve!: (code: number | null) => void;
      const done = new Promise<number | null>((r) => (resolve = r));
      const launched: LaunchedProcess = {
        done,
        output: () => output,
        running: () => running,
        kill: () => launch.finish(null),
      };
      const launch: FakeLaunch = {
        command,
        args: [...args],
        finish(code, text = "") {
          output += text;
          running = false;
          resolve(code);
        },
      };
      launches.push(launch);
      return launched;
    },
    isExecutable: async (path) => executables.has(path),
    exists: async (path) => (options.apps ?? []).includes(path),
    async readFile(path) {
      const content = options.files?.[path];
      if (content === undefined) throw new Error("ENOENT");
      return content;
    },
  };
  return { system, runs, launches };
}

function host(system: KimiSystem) {
  return new KimiHost(system, { windowSettleMs: 20 });
}

/** Waits until the host has launched `count` processes. */
async function launched(launches: FakeLaunch[], count: number) {
  for (let attempt = 0; launches.length < count && attempt < 100; attempt++)
    await new Promise((resolve) => setImmediate(resolve));
  assert.ok(launches.length >= count, `expected ${count} launches`);
}

async function rejectsWith(promise: Promise<unknown>, code: string) {
  await assert.rejects(
    promise,
    (error) => isPluginError(error) && error.code === code,
  );
}

test("parses KimiCU CLI output", () => {
  assert.deepEqual(
    parsePermissionStatus(
      "permissions: accessibility=false screenRecording=true",
    ),
    { accessibility: false, screenRecording: true },
  );
  assert.equal(parsePermissionStatus("unknown command: xpc-ping"), null);
  assert.equal(parseRuntimeSocket("runtimeSocket: listening"), true);
  assert.equal(parseRuntimeSocket("runtimeSocket: missing"), false);
  assert.equal(parseRuntimeSocket(""), null);
  assert.equal(
    parseServiceState("SMAppService status=1 (1=enabled)"),
    "enabled",
  );
  assert.equal(parseServiceState("status=2"), "requires-approval");
  assert.equal(parseServiceState("status=0"), "not-registered");
  assert.equal(parseServiceState("status=3"), "not-found");
  assert.equal(parseServiceState("weird"), "unknown");
  assert.deepEqual(
    parseFeatureSwitches('{"enabled_domains":["computer-use","browser-use"]}'),
    { computerUse: true, browserUse: true },
  );
  assert.deepEqual(parseFeatureSwitches('{"enabled_domains":[]}'), {
    computerUse: false,
    browserUse: false,
  });
  assert.deepEqual(parseFeatureSwitches("not json"), {
    computerUse: null,
    browserUse: null,
  });
  assert.deepEqual(parseFeatureSwitches(null), {
    computerUse: null,
    browserUse: null,
  });
});

test("parses the browser bridge status and the health check", () => {
  assert.deepEqual(
    parseBridgeStatus('{"addr":"127.0.0.1:10086","running":false}'),
    {
      running: false,
      addr: "127.0.0.1:10086",
      version: null,
      extensionConnected: null,
      extensionVersion: null,
      versionMismatch: false,
    },
  );
  assert.deepEqual(
    parseBridgeStatus(
      'daemon\n{"addr":"127.0.0.1:10086","running":true,"version":"2.0.26","extension_connected":true,"extension_version":"1.4.0","version_mismatch":true}',
    ),
    {
      running: true,
      addr: "127.0.0.1:10086",
      version: "2.0.26",
      extensionConnected: true,
      extensionVersion: "1.4.0",
      versionMismatch: true,
    },
  );
  // A running daemon that does not report the extension has none connected.
  assert.equal(
    parseBridgeStatus('{"running":true}')?.extensionConnected,
    false,
  );
  assert.equal(parseBridgeStatus("Error: no daemon"), null);

  const check = parseHealthCheck(
    '{"health":{"screen_recording":true,"codeact_read":false,"future_probe":true},"ok":false,"message":"Grant access.","stage":"permissions"}',
    5,
  );
  assert.deepEqual(check, {
    ok: false,
    stage: "permissions",
    message: "Grant access.",
    checkedAt: 5,
    items: [
      {
        id: "screen_recording",
        label: "Screen Recording permission",
        ok: true,
      },
      { id: "codeact_read", label: "Read-only CodeAct call", ok: false },
      { id: "future_probe", label: "future probe", ok: true },
    ],
  });
  assert.equal(parseHealthCheck("usage: kimi-cu fix", 0), null);
});

test("builds and recognizes the KimiCU MCP server entry", () => {
  const paths = kimiPaths({}, "/Users/test");
  assert.equal(paths.mcpLauncher, LAUNCHER);
  assert.equal(paths.settingsFile, "/Users/test/.kimi-cu/cua-settings.json");
  assert.deepEqual(kimiMcpServerEntry(paths), {
    command: LAUNCHER,
    args: KIMI_MCP_ARGS,
  });
  assert.equal(
    kimiPaths({ KIMI_CU_APP_BUNDLE: "/Volumes/Apps/KimiCU.app" }, "/h").cli,
    "/Volumes/Apps/KimiCU.app/Contents/MacOS/kimi-cu",
  );
  assert.deepEqual(
    findKimiMcpServers(
      {
        github: { command: "npx", args: ["github-mcp"] },
        "kimi-legacy": {
          command: "/Applications/KimiCU.app/Contents/MacOS/kimi-cu",
          enabled: false,
        },
        "kimi-cu": { command: LAUNCHER, args: KIMI_MCP_ARGS },
        wrapper: { command: "/Users/test/.kimi-code/bin/kimi-cu-mcp" },
      },
      paths,
    ),
    [
      { name: "kimi-cu", enabled: true },
      { name: "kimi-legacy", enabled: false },
      { name: "wrapper", enabled: true },
    ],
  );
});

test("reports KimiCU's state and caches the probes briefly", async () => {
  const { system, runs } = fakeSystem({
    files: {
      "/Users/test/.kimi-cu/cua-settings.json":
        '{"enabled_domains":["computer-use"]}',
    },
  });
  const kimi = host(system);
  const codex = {
    readMcpServerConfigs: async () => ({
      "kimi-cu": { command: LAUNCHER, args: KIMI_MCP_ARGS },
    }),
    writeMcpServerConfig: async () => {},
  };
  const status = await kimi.status(codex, "/Users/test/.codex/config.toml");
  assert.equal(status.host, "Studio Mac");
  assert.equal(status.supported, true);
  assert.deepEqual(status.app, {
    installed: true,
    path: APP,
    version: "0.7.7",
  });
  assert.deepEqual(status.service, { state: "enabled", detail: null });
  assert.deepEqual(status.permissions, {
    accessibility: true,
    screenRecording: false,
    runtimeListening: true,
    error: null,
  });
  assert.deepEqual(status.features, { computerUse: true, browserUse: false });
  assert.deepEqual(status.codex, {
    available: true,
    connected: true,
    serverName: "kimi-cu",
    disabled: false,
    configPath: "/Users/test/.codex/config.toml",
    error: null,
  });
  assert.equal(status.installCommand, KIMI_INSTALL_COMMAND);

  const probes = runs.length;
  await kimi.status(null, "/x");
  assert.equal(
    runs.length,
    probes,
    "a second read within the cache window probes nothing",
  );
  kimi.invalidate();
  const again = await kimi.status(null, "/x");
  assert.ok(runs.length > probes);
  assert.equal(again.codex.available, false);
});

test("reports a missing app, an unreachable service and other platforms", async () => {
  const missing = await host(fakeSystem({ installed: false }).system).status(
    null,
    "/x",
  );
  assert.equal(missing.app.installed, false);
  assert.equal(missing.permissions.accessibility, null);

  const { system } = fakeSystem({
    outputs: {
      "kimi-cu xpc-ping": { code: 1, stdout: "", stderr: "connection invalid" },
    },
  });
  const down = await host(system).status(null, "/x");
  assert.equal(down.permissions.screenRecording, null);
  assert.equal(down.permissions.error, "connection invalid");

  const linux = host(fakeSystem({ platform: "linux" }).system);
  const status = await linux.status(null, "/x");
  assert.equal(status.supported, false);
  assert.match(status.unsupportedReason ?? "", /macOS/);
  assert.equal((await linux.bridgeStatus()).available, false);
  await rejectsWith(linux.openSystemSettings("accessibility"), "conflict");
  await rejectsWith(linux.install(), "conflict");
});

test("opens KimiCU's windows once and reports failures", async () => {
  const { system, launches } = fakeSystem();
  const kimi = host(system);
  assert.equal(
    (await kimi.openControlPanel()).message,
    "Opened the Kimi Computer Use panel on Studio Mac.",
  );
  assert.deepEqual(
    launches.map((launch) => launch.args),
    [["preview-control-panel"]],
  );
  assert.equal(launches[0]!.command, CLI);
  assert.equal(
    (await kimi.openControlPanel()).message,
    "Already open on Studio Mac.",
  );
  assert.equal(launches.length, 1, "an open panel is reused");
  launches[0]!.finish(0);
  await new Promise((resolve) => setImmediate(resolve));
  await kimi.openControlPanel();
  await launched(launches, 2);
  assert.equal(launches.length, 2, "a closed panel opens again");
  launches[1]!.finish(0);

  const failing = fakeSystem();
  const broken = host(failing.system);
  const opening = broken.openControlPanel();
  await launched(failing.launches, 1);
  failing.launches[0]!.finish(64, "unknown command: preview-control-panel\n");
  await rejectsWith(opening, "upstream");

  await rejectsWith(
    host(fakeSystem({ installed: false }).system).openControlPanel(),
    "not-found",
  );
});

test("guides permissions through KimiCU and falls back for old builds", async () => {
  const { system, launches } = fakeSystem();
  const kimi = host(system);

  const granted = kimi.requestPermission("accessibility");
  await launched(launches, 1);
  launches[0]!.finish(
    0,
    "permissions: accessibility=true screenRecording=true\n",
  );
  assert.equal((await granted).message, "Already granted to KimiCU.");
  assert.deepEqual(launches[0]!.args, ["request-permissions", "--ax"]);

  const waiting = await kimi.requestPermission("screen-recording");
  assert.equal(
    waiting.message,
    "Opened the Kimi permission guide on Studio Mac.",
  );
  assert.deepEqual(launches[1]!.args, ["request-permissions", "--screen"]);
  launches[1]!.finish(0);
  await new Promise((resolve) => setImmediate(resolve));

  const old = kimi.openPermissionGuide();
  await launched(launches, 3);
  assert.deepEqual(launches[2]!.args, ["preview-onboarding"]);
  launches[2]!.finish(64, "unknown command: preview-onboarding");
  await launched(launches, 4);
  assert.deepEqual(launches[3]!.args, [
    "request-permissions",
    "--ax",
    "--screen",
  ]);
  assert.match((await old).message, /permission guide/);
});

test("opens System Settings and extension stores on the Mac", async () => {
  const { system, runs } = fakeSystem({
    apps: ["/Applications/Google Chrome.app"],
  });
  const kimi = host(system);
  await kimi.openSystemSettings("screen-recording");
  assert.ok(runs.includes(`open ${SYSTEM_SETTINGS_URLS["screen-recording"]}`));

  const browsers = await kimi.browsers();
  assert.deepEqual(
    browsers.map((browser) => [browser.id, browser.installed]),
    [
      ["chrome", true],
      ["edge", false],
    ],
  );
  await kimi.openExtensionStore("chrome");
  assert.ok(
    runs.includes(
      "open -a Google Chrome https://chromewebstore.google.com/detail/kimi/fldmhceldgbpfpkbgopacenieobmligc",
    ),
  );
  await rejectsWith(kimi.openExtensionStore("edge"), "not-found");
});

test("starts the browser bridge and runs the health check", async () => {
  const { system, runs } = fakeSystem({
    outputs: {
      "kimi-webbridge start": ok("started\n"),
      "kimi-cu fix --check --json": ok(
        '{"health":{"accessibility":true},"ok":true,"message":"ready","stage":"ready"}',
      ),
    },
  });
  const kimi = host(system);
  assert.equal(
    (await kimi.startBridge()).message,
    "Started the browser bridge.",
  );
  await rejectsWith(kimi.startBridge(true), "upstream");
  assert.deepEqual(runs.slice(-2), [
    "kimi-webbridge start",
    "kimi-webbridge restart",
  ]);
  const check = await kimi.healthCheck();
  assert.equal(check.ok, true);
  assert.deepEqual(check.items, [
    { id: "accessibility", label: "Accessibility permission", ok: true },
  ]);
});

test("runs the official installer once and reports its progress", async () => {
  const { system, launches } = fakeSystem({ installed: false });
  const kimi = host(system);
  assert.match(
    (await kimi.install()).message,
    /Started the KimiCU installer on Studio Mac/,
  );
  assert.equal(launches[0]!.command, "/bin/bash");
  assert.deepEqual(launches[0]!.args, [
    "-c",
    `set -o pipefail; ${KIMI_INSTALL_COMMAND}`,
  ]);
  assert.equal(
    (await kimi.install()).message,
    "The KimiCU installer is already running.",
  );
  assert.equal(launches.length, 1);
  assert.equal((await kimi.status(null, "/x")).install.running, true);

  launches[0]!.finish(1, "curl: (6) Could not resolve host\n");
  await new Promise((resolve) => setImmediate(resolve));
  const install = (await kimi.status(null, "/x")).install;
  assert.equal(install.running, false);
  assert.equal(install.exitCode, 1);
  assert.match(install.log, /Could not resolve host/);
});

test("connects and disconnects Codex through its config", async () => {
  const servers: Record<string, Record<string, unknown>> = {
    github: { command: "npx" },
  };
  const writes: Array<[string, unknown]> = [];
  const codex = {
    readMcpServerConfigs: async () => structuredClone(servers),
    writeMcpServerConfig: async (
      name: string,
      value: Record<string, unknown> | null,
    ) => {
      writes.push([name, value]);
      if (value) servers[name] = value;
      else delete servers[name];
    },
  };
  const kimi = host(fakeSystem().system);
  const config = "/Users/test/.codex/config.toml";

  assert.match(
    (await kimi.connectCodex(codex, config)).message,
    /Added "kimi-cu"/,
  );
  assert.deepEqual(writes, [
    ["kimi-cu", { command: LAUNCHER, args: KIMI_MCP_ARGS }],
  ]);
  assert.match(
    (await kimi.connectCodex(codex, config)).message,
    /already uses KimiCU/,
  );
  assert.equal(writes.length, 1);

  // An entry KimiCU wrote under another name, switched off, is switched back on.
  delete servers["kimi-cu"];
  servers["kimi"] = { command: LAUNCHER, args: ["mcp"], enabled: false };
  await kimi.connectCodex(codex, config);
  assert.deepEqual(writes.at(-1), [
    "kimi",
    { command: LAUNCHER, args: KIMI_MCP_ARGS },
  ]);

  servers["kimi-cu"] = { command: LAUNCHER };
  const removed = await kimi.disconnectCodex(codex, config);
  assert.match(removed.message, /"kimi-cu", "kimi"/);
  assert.deepEqual(Object.keys(servers), ["github"]);
  assert.equal(
    (await kimi.disconnectCodex(codex, config)).message,
    "Codex is not connected to KimiCU.",
  );

  await rejectsWith(kimi.connectCodex(null, config), "service-unavailable");
  await rejectsWith(
    host(fakeSystem({ installed: false }).system).connectCodex(codex, config),
    "not-found",
  );
});
