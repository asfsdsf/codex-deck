import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Every file under these directories is part of the surface.
const surfaceDirectories = ["api/plugins/", "builtin-plugins/"];

const surfaceFiles = [
  "api/codex-home-runtime-manager.ts",
  "api/llm-conversations.ts",
  "api/remote/remote-server-client.ts",
  "api/diff-guide.ts",
  "api/diff-guide-store.ts",
  "api/server/diff-guide-routes.ts",
  "web/components/diff-guide-viewer.tsx",
  "web/components/session-delete-dialog.tsx",
  "builtin-plugins/sessions/session-list.tsx",
  "web/diff-guide-html.ts",
  "web/transport/remote.ts",
  "tests/unit/diff-guide.test.ts",
  "web/app/codex-deck-app.tsx",
  "web/components/message-composer.tsx",
  "web/components/remote-admin-app.tsx",
  "web/components/password-field.tsx",
  "web/detect-mobile-phone.ts",
  "web/remote-login.ts",
  "web/hooks/use-codex-memories.ts",
  "web/hooks/use-codex-pets.ts",
  "web/hooks/use-session-hooks-pane.ts",
  "builtin-plugins/right-pane/right-pane.tsx",
  "web/components/hooks-pane.tsx",
  "web/components/memories-modal.tsx",
  "web/transport/types.ts",
  "web/transport/local.ts",
  "web/slash-commands.ts",
  "tests/unit/slash-commands.test.ts",
  "api/codex-app-server-hooks.ts",
  "api/server/hooks-routes.ts",
  "api/server/hook-run-routes.ts",
  "api/server/terminal-routes.ts",
  "api/server/workflow-routes.ts",
  "api/server/git-workspace-routes.ts",
  "api/server/workspace-file-routes.ts",
  "api/server/route-helpers.ts",
  "api/server/create-server.ts",
  "api/storage/hooks.ts",
];

const command = [
  fileURLToPath(import.meta.resolve("typescript/bin/tsc")),
  "--noEmit",
  "--pretty",
  "false",
  "-p",
  "tsconfig.test.json",
];

const result = spawnSync(process.execPath, command, {
  cwd: process.cwd(),
  encoding: "utf8",
  maxBuffer: 16 * 1024 * 1024,
});
if (result.error) throw result.error;
if (result.signal) throw new Error("TypeScript exited with " + result.signal);

const stdout = result.stdout ?? "";
const stderr = result.stderr ?? "";
const combined = `${stdout}${stderr}`;

const relevantLines = combined
  .split(/\r?\n/)
  .map((line) => line.replaceAll("\\", "/"))
  .filter(
    (line) =>
      (surfaceDirectories.some((directory) => line.startsWith(directory)) &&
        !line.includes("TS6142")) ||
      surfaceFiles.some(
        (file) => line.includes(`${file}(`) || line.includes(`${file}:`),
      ),
  );

if (relevantLines.length > 0) {
  process.stderr.write(`${relevantLines.join("\n")}\n`);
  process.exit(1);
}

if (result.status && result.status !== 0) {
  process.stdout.write(
    "typecheck-refactor-surface: ignored non-surface TypeScript errors\n",
  );
}
