import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { helperPath } from "./helper.mjs";

// Codex config must outlive any one temporary release folder. Start from
// the portable bundle and follow only a release that the tray promoted.
function serverUrl(stateDir) {
  if (stateDir) {
    const pointer = join(stateDir, "active-release");
    if (existsSync(pointer)) {
      const id = readFileSync(pointer, "utf8").trim();
      if (/^(source|npm)-[a-f0-9]{32}$/.test(id)) {
        const file = join(
          stateDir,
          "releases",
          id,
          id.startsWith("npm-") ? "node_modules/codex-deck" : "",
          "native/windows-computer-use/mcp.mjs",
        );
        if (existsSync(file)) return pathToFileURL(file);
      }
    }
  }
  return new URL("./mcp.mjs", import.meta.url);
}
const [, , command, stateDir] = process.argv;
if (command === "mcp") {
  const { serve } = await import(serverUrl(stateDir));
  serve();
} else {
  try {
    const result = execFileSync(
      helperPath(),
      [command, ...process.argv.slice(3)],
      {
        windowsHide: true,
        timeout: 10000,
        encoding: "utf8",
        stdio: "pipe",
      },
    );
    process.stdout.write(result);
  } catch (error) {
    process.stderr.write(String(error.stdout || error.message));
    process.exitCode = 1;
  }
}
