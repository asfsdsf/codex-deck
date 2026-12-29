#!/usr/bin/env node
import { program } from "commander";
import { createServer } from "./server";
import { DaemonUpdater } from "./daemon-updater";
import {
  WINDOWS_TRAY_UPDATE_EXIT,
  WindowsTrayUpdates,
} from "./windows-tray-updates";
import { join } from "path";
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname } from "path";
import { createHash } from "crypto";
import { resolveDefaultCodexHome } from "./codex-home";
import {
  describeIgnoredHomeConfigKeys,
  getCodexDeckHomeConfigPath,
  loadCodexDeckHomeConfig,
  loadCodexDeckStartupConfig,
  resolveCodexDeckOptions,
  type CodexDeckCliOptions,
} from "./config";
import {
  CODEX_HOME_RUNTIME_CHILD_ENV,
  CODEX_HOME_RUNTIME_MAIN_HOME_ENV,
} from "./codex-home-runtime-manager";
import { startCodexHomeRuntimeWorker } from "./codex-home-runtime-worker";
import { dumpPlugins } from "./plugins/dump";
import { registerPluginCliCommands } from "./plugins/cli";
import { globalPluginDeckDir } from "./plugins/paths";
import { DECK_BUILTIN_PLUGINS } from "../builtin-plugins/catalog";
import { coreBuiltinMeta } from "../builtin-plugins/core/server";
import { buildCodexHomeRegistry } from "./codex-home-registry";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Set once the server exists: stops the package plugin whose code raised a
// stray error and reports whether it did.
let failPluginForError: ((error: unknown) => boolean) | null = null;

// A stray rejected promise must not take down the daemon and every browser
// connected to it; one raised by a package plugin also stops that plugin.
process.on("unhandledRejection", (reason) => {
  if (failPluginForError?.(reason)) {
    console.error("Unhandled promise rejection in a plugin:", reason);
    return;
  }
  console.error("Unhandled promise rejection:", reason);
});
// An uncaught exception from a package plugin stops only that plugin. Any
// other leaves the process state unknown: exit and let the launchd/systemd
// unit restart the daemon; forked Codex home runtimes notice the closed IPC
// channel and shut themselves down.
process.on("uncaughtException", (error) => {
  if (failPluginForError?.(error)) {
    console.error("Uncaught exception in a plugin:", error);
    return;
  }
  console.error("Uncaught exception:", error);
  process.exit(1);
});

function getVersion(): string {
  try {
    const pkgPath = join(__dirname, "..", "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf-8"));
    return pkg.version;
  } catch {
    return "0.1.0";
  }
}

program
  .name("codex-deck")
  .description("A beautiful web UI for browsing Codex CLI conversation history")
  .version(getVersion())
  .option("-p, --port <number>", "Port to listen on", "12001")
  .option("--local-only", "Listen on 127.0.0.1 only")
  .option("-d, --dir <path>", "Codex directory path", resolveDefaultCodexHome())
  .option("--dev", "Enable CORS for development")
  .option("--no-open", "Do not open browser automatically")
  .option(
    "--safe-mode",
    "Run only the built-in plugins as shipped, ignoring packages, patch files and replacements (env: CODEXDECK_SAFE_MODE=1)",
  )
  .option(
    "--dump-plugins",
    "Print the plugins the Codex home in --dir would run and which file decided it, as JSON, and exit",
  )
  .option(
    "--remote-server-url <url>",
    "Attach this codex-deck process to a remote codex-deck server (env: CODEXDECK_REMOTE_SERVER_URL)",
  )
  .option(
    "--remote-username <username>",
    "Remote login username bound to this CLI (env: CODEXDECK_REMOTE_USERNAME)",
  )
  .option(
    "--remote-password <password>",
    "Remote login password shared between the web app and this CLI (env: CODEXDECK_REMOTE_PASSWORD)",
  )
  .option(
    "--remote-setup-token <token>",
    "Reusable setup token that authorizes this CLI with the remote server (env: CODEXDECK_REMOTE_SETUP_TOKEN)",
  )
  .option(
    "--remote-machine-id <id>",
    "Stable machine id for remote codex-deck server mode (env: CODEXDECK_REMOTE_MACHINE_ID)",
  )
  .option(
    "--remote-pinned-realm-id <realmId>",
    "Pinned remote auth realm id. Refuse login if server bootstrap realm differs. (env: CODEXDECK_REMOTE_PINNED_REALM_ID)",
  )
  .option(
    "--remote-pinned-opaque-server-key <publicKey>",
    "Pinned remote OPAQUE server public key. Refuse login if bootstrap key differs. (env: CODEXDECK_REMOTE_PINNED_OPAQUE_SERVER_KEY)",
  );

function deriveMachineId(codexDir: string): string {
  return createHash("sha256")
    .update(`${process.platform}:${process.env.HOSTNAME || ""}:${codexDir}`)
    .digest("hex")
    .slice(0, 24);
}

registerPluginCliCommands(program, {
  packageRoot: join(__dirname, ".."),
  builtins: [coreBuiltinMeta, ...DECK_BUILTIN_PLUGINS],
  resolveCodexDir: (cliDir?: string) => {
    const startup = loadCodexDeckStartupConfig({ cliDir });
    return startup.mainCodexHome.path;
  },
});

async function runServer(): Promise<void> {
  const rawOpts = program.opts<{
    port: string;
    localOnly?: boolean;
    dir: string;
    dev: boolean;
    open: boolean;
    safeMode?: boolean;
    dumpPlugins?: boolean;
    remoteServerUrl?: string;
    remoteUsername?: string;
    remotePassword?: string;
    remoteSetupToken?: string;
    remoteMachineId?: string;
    remotePinnedRealmId?: string;
    remotePinnedOpaqueServerKey?: string;
  }>();

  function isCliProvided(name: string): boolean {
    return program.getOptionValueSource(name) === "cli";
  }

  const cliOptions: CodexDeckCliOptions = {
    port: isCliProvided("port") ? rawOpts.port : undefined,
    dir: isCliProvided("dir") ? rawOpts.dir : undefined,
    dev: isCliProvided("dev") ? rawOpts.dev : undefined,
    open: isCliProvided("open") ? rawOpts.open : undefined,
    remoteServerUrl: isCliProvided("remoteServerUrl")
      ? rawOpts.remoteServerUrl
      : undefined,
    remoteUsername: isCliProvided("remoteUsername")
      ? rawOpts.remoteUsername
      : undefined,
    remotePassword: isCliProvided("remotePassword")
      ? rawOpts.remotePassword
      : undefined,
    remoteSetupToken: isCliProvided("remoteSetupToken")
      ? rawOpts.remoteSetupToken
      : undefined,
    remoteMachineId: isCliProvided("remoteMachineId")
      ? rawOpts.remoteMachineId
      : undefined,
    remotePinnedRealmId: isCliProvided("remotePinnedRealmId")
      ? rawOpts.remotePinnedRealmId
      : undefined,
    remotePinnedOpaqueServerKey: isCliProvided("remotePinnedOpaqueServerKey")
      ? rawOpts.remotePinnedOpaqueServerKey
      : undefined,
  };

  const isRuntimeChild =
    process.env[CODEX_HOME_RUNTIME_CHILD_ENV]?.trim() === "1";
  // Only the Windows tray's direct child owns the redirected standard streams.
  // Do not pass the launcher protocol on to other homes or terminal commands.
  const windowsTray =
    process.platform === "win32" &&
    !isRuntimeChild &&
    process.env.CODEX_DECK_WINDOWS_TRAY === "1";
  const trayUpdateDir = process.env.CODEX_DECK_WINDOWS_UPDATE_DIR;
  const trayUpdates =
    windowsTray && trayUpdateDir
      ? new WindowsTrayUpdates(
          trayUpdateDir,
          process.env.CODEX_DECK_WINDOWS_RELEASE || null,
        )
      : undefined;
  delete process.env.CODEX_DECK_WINDOWS_TRAY;
  // Other homes need the path (without the management flag) to register
  // a stable Computer Use MCP entry across tray updates.
  delete process.env.CODEX_DECK_WINDOWS_RELEASE;
  // A Codex home runtime serves the home in its `--dir`, but its settings come
  // from the main config, as they do for the daemon that started it.
  const runtimeMainCodexHome = isRuntimeChild
    ? process.env[CODEX_HOME_RUNTIME_MAIN_HOME_ENV]?.trim() || undefined
    : undefined;
  const startupConfig = loadCodexDeckStartupConfig({
    cliDir: runtimeMainCodexHome ?? cliOptions.dir,
  });
  const { config } = startupConfig;
  if (!isRuntimeChild) {
    if (startupConfig.path && !rawOpts.dumpPlugins) {
      console.log(`Loaded config from ${startupConfig.path}`);
    }
    for (const warning of startupConfig.warnings) {
      console.warn(warning);
    }
  }

  const opts = resolveCodexDeckOptions(
    {
      ...cliOptions,
      dir: isRuntimeChild ? cliOptions.dir : startupConfig.mainCodexHome.path,
    },
    config,
  );

  if (rawOpts.dumpPlugins) {
    const dump = await dumpPlugins({
      deckDir: join(opts.dir, "codex-deck"),
      globalDeckDir: globalPluginDeckDir(opts.dir),
      builtins: [coreBuiltinMeta, ...DECK_BUILTIN_PLUGINS],
    });
    await new Promise<void>((resolveWrite) => {
      process.stdout.write(`${JSON.stringify(dump, null, 2)}\n`, () =>
        resolveWrite(),
      );
    });
    process.exit(0);
  }

  // The runtimes of other Codex homes inherit it.
  if (rawOpts.safeMode) process.env.CODEXDECK_SAFE_MODE = "1";

  if (process.env.CODEXDECK_REMOTE_ACCESS_PASSWORD?.trim()) {
    console.error(
      "CODEXDECK_REMOTE_ACCESS_PASSWORD has been removed. Use CODEXDECK_REMOTE_PASSWORD.",
    );
    process.exit(1);
  }

  if (
    opts.remoteServerUrl &&
    (!opts.remoteSetupToken || !opts.remoteUsername || !opts.remotePassword)
  ) {
    console.error(
      "Remote mode requires --remote-setup-token, --remote-username, and --remote-password.",
    );
    process.exit(1);
  }

  const homeRegistry = isRuntimeChild
    ? []
    : buildCodexHomeRegistry({
        mainCodexHome: opts.dir,
        mainConfig: config,
      });
  const additionalCodexHomes = homeRegistry.filter((home) => !home.isMain);
  for (const home of additionalCodexHomes) {
    if (!home.available) {
      console.warn(
        `Codex home ${home.id} is unavailable: ${home.unavailableReason || "unknown reason"}`,
      );
      continue;
    }
    const warning = describeIgnoredHomeConfigKeys(
      getCodexDeckHomeConfigPath(home.path),
      loadCodexDeckHomeConfig(home.path),
      "additional",
    );
    if (warning) {
      console.warn(warning);
    }
  }

  const appVersion = getVersion();
  const server = createServer({
    port: opts.port,
    appVersion,
    daemonUpdater: trayUpdates
      ? new DaemonUpdater({
          currentVersion: appVersion,
          managed: true,
          windowsTray: trayUpdates,
          startDirectory: process.env.CODEX_DECK_DAEMON_START_DIRECTORY,
          npmExecutable: process.env.CODEX_DECK_DAEMON_NPM_BIN,
          pnpmExecutable: process.env.CODEX_DECK_DAEMON_PNPM_BIN,
          scheduleRestart: () => {
            // Let the POST response and final SSE output reach every browser.
            setTimeout(
              () => void shutdown(WINDOWS_TRAY_UPDATE_EXIT),
              1_000,
            ).unref();
          },
        })
      : undefined,
    codexDir: opts.dir,
    codexDirSource: isRuntimeChild
      ? undefined
      : startupConfig.mainCodexHome.source,
    conversationHoverCodexHome: isRuntimeChild
      ? process.env[CODEX_HOME_RUNTIME_MAIN_HOME_ENV]?.trim() || undefined
      : undefined,
    hostname: rawOpts.localOnly ? "127.0.0.1" : "0.0.0.0",
    runtimeEntryPath: isRuntimeChild ? undefined : __filename,
    warmAppServer: true,
    additionalCodexHomes,
    dev: opts.dev,
    open: isRuntimeChild ? false : opts.open,
    remoteServerUrl: isRuntimeChild ? undefined : opts.remoteServerUrl,
    remoteUsername: isRuntimeChild ? undefined : opts.remoteUsername,
    remotePassword: isRuntimeChild ? undefined : opts.remotePassword,
    remoteSetupToken: isRuntimeChild ? undefined : opts.remoteSetupToken,
    remoteMachineId: isRuntimeChild
      ? undefined
      : opts.remoteMachineId || deriveMachineId(opts.dir),
    remotePinnedRealmId: isRuntimeChild ? undefined : opts.remotePinnedRealmId,
    remotePinnedOpaqueServerPublicKey: isRuntimeChild
      ? undefined
      : opts.remotePinnedOpaqueServerKey,
  });

  // A runtime child gets the same grace period its parent waits before sending
  // SIGKILL. The daemon waits longer so its runtime children can finish theirs.
  const SHUTDOWN_TIMEOUT_MS = isRuntimeChild ? 5_000 : 10_000;

  let shuttingDown = false;
  const shutdown = async (exitCode: number) => {
    if (shuttingDown) return;
    shuttingDown = true;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const stopped = await Promise.race([
      Promise.resolve()
        .then(() => server.stop())
        .then(
          () => true,
          (error: unknown) => {
            console.error(`Failed to stop server: ${toErrorMessage(error)}`);
            return true;
          },
        ),
      new Promise<false>((resolveTimeout) => {
        timeout = setTimeout(() => resolveTimeout(false), SHUTDOWN_TIMEOUT_MS);
      }),
    ]);
    clearTimeout(timeout);
    if (!stopped) {
      console.error(
        `Server did not stop within ${SHUTDOWN_TIMEOUT_MS} ms; exiting anyway.`,
      );
    }
    process.exit(exitCode);
  };
  process.on("SIGINT", () => {
    console.log("\nShutting down...");
    void shutdown(0);
  });
  process.on("SIGTERM", () => {
    void shutdown(0);
  });

  failPluginForError = (error) => server.failPluginForError(error);

  const startup = isRuntimeChild
    ? server.initialize().then(() =>
        startCodexHomeRuntimeWorker(
          {
            fetch: (request) => server.app.fetch(request),
          },
          {
            subscribeActivity: server.homeActivity.subscribe,
            onActivityChanged: server.homeActivity.publish,
            onDisconnect: () => {
              console.error(
                `Codex home runtime for ${opts.dir} lost its parent daemon; shutting down.`,
              );
              return shutdown(0);
            },
          },
        ),
      )
    : server.start().then(async () => {
        if (windowsTray) {
          await trayUpdates?.markReady();
          // Windows process termination skips SIGTERM. Closing the launcher's
          // private pipe lets plugins, terminals and home runtimes shut down.
          process.stdin.once("end", () => void shutdown(0));
          process.stdin.resume();
          process.stdout.write(`CODEX_DECK_READY ${opts.port}\n`);
        }
      });

  startup.catch((err) => {
    const message = toErrorMessage(err);
    if (isRuntimeChild && process.send && process.connected) {
      process.send(
        {
          type: "codex-home-runtime-startup-error",
          error: message,
        },
        undefined,
        undefined,
        () => {},
      );
    }
    console.error(`Failed to start server: ${message}`);
    // initialize() may already have started watchers, plugin workers and
    // background Codex home runtimes; release them before exiting.
    void shutdown(1);
  });
}

program.action(runServer);
await program.parseAsync(process.argv);
