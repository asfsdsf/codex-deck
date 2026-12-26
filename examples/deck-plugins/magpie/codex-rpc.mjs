import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { failure } from "./gateway.mjs";

// Deck exposes diagnostics by thread, but no config writer or config lookup
// by project directory. Use a short-lived Codex process for just these RPCs.
// The executable, home and RPC methods always come from the server.
async function request(home, method, params, signal) {
  const configured = process.env.CODEX_CLI_PATH?.trim().replace(
    /^(?:"(.*)"|'(.*)')$/,
    "$1$2",
  );
  const desktop = "/Applications/Codex.app/Contents/Resources/codex";
  try {
    return await run(configured || "codex", home, method, params, signal);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    if (!configured && process.platform === "darwin" && existsSync(desktop))
      return run(desktop, home, method, params, signal);
    throw failure(
      "service-unavailable",
      "Codex is missing. Set CODEX_CLI_PATH for Codex Deck.",
    );
  }
}

async function run(executable, home, method, params, signal) {
  signal.throwIfAborted();
  const child = spawn(executable, ["app-server", "--listen", "stdio://"], {
    cwd: home,
    env: { ...process.env, CODEX_HOME: home },
    windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const timeout = AbortSignal.timeout(12_000);
  const cancel = AbortSignal.any([signal, timeout]);
  const stop = () => {
    lines.close();
    child.kill("SIGKILL");
  };
  cancel.addEventListener("abort", stop, { once: true });
  let processError;
  child.once("error", (error) => {
    processError = error;
    lines.close();
  });
  child.stdin.on("error", () => lines.close());
  const send = (message) => child.stdin.write(JSON.stringify(message) + "\n");
  try {
    let id = 1;
    send({
      id,
      method: "initialize",
      params: {
        clientInfo: {
          name: "codex_deck_magpie",
          title: "Magpie",
          version: "1.0.1",
        },
      },
    });
    for await (const line of lines) {
      if (cancel.aborted) break;
      let packet;
      try {
        packet = JSON.parse(line);
      } catch {
        continue;
      }
      if (packet?.method || packet?.id !== id) continue;
      if (
        packet.error?.data?.config_write_error_code === "configVersionConflict"
      )
        throw failure(
          "conflict",
          "The Codex config changed. Refresh and review the new settings.",
        );
      // Raw RPC errors and notifications can include config or credentials.
      if (packet.error)
        throw failure(
          "upstream",
          "Codex rejected the request. Check Config diagnostics.",
        );
      if (id === 2) return packet.result;
      send({ method: "initialized" });
      send({ id: ++id, method, params });
    }
    if (processError?.code === "ENOENT") throw processError;
    if (timeout.aborted)
      throw failure("timeout", "Codex took too long. Refresh before retrying.");
    if (signal.aborted) throw failure("canceled", "The request was canceled.");
    throw failure(
      "upstream",
      "Codex stopped before replying. Refresh to check the current config.",
    );
  } finally {
    cancel.removeEventListener("abort", stop);
    lines.close();
    child.stdin.end();
    // Allow normal shutdown after EOF, including on a failed config write.
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      const force = setTimeout(stop, 1000);
      force.unref();
      child.once("exit", () => clearTimeout(force));
    }
  }
}

export async function readProjectConfig(home, cwd, signal) {
  return request(home, "config/read", { cwd, includeLayers: !cwd }, signal);
}

export async function writeConfig(home, version, edits, signal) {
  const result = await request(
    home,
    "config/batchWrite",
    { edits, expectedVersion: version, reloadUserConfig: false },
    signal,
  );
  if (result?.status !== "ok" && result?.status !== "okOverridden")
    throw failure(
      "upstream",
      "Codex did not confirm the change. Refresh to check this home.",
    );
  return { overridden: result.status === "okOverridden" };
}
