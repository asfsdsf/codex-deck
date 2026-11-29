#!/usr/bin/env node
// Builds the Codex Deck Browser extension into dist/browser-extension:
// the side panel (React), the background service worker (ES module) and the
// content script (classic IIFE, injected on demand). Load that folder with
// "Load unpacked" in chrome://extensions or edge://extensions.
import {
  cpSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { build } from "vite";

const root = dirname(fileURLToPath(import.meta.url));
export const defaultOutDir = join(root, "..", "dist", "browser-extension");
export const DEFAULT_BRIDGE_PORT = 17860;

/**
 * Builds the extension. Tests build a copy for a port of their own, so a
 * copy installed in the user's browser (which talks to 17860) never joins a
 * test bridge, and test runs never reach the user's bridge.
 */
export async function buildExtension({
  outDir = defaultOutDir,
  port = DEFAULT_BRIDGE_PORT,
} = {}) {
  const common = {
    root,
    configFile: false,
    logLevel: "warn",
    publicDir: false,
    define: { __CODEX_DECK_BRIDGE_PORT__: JSON.stringify(port) },
  };
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  await build({
    ...common,
    base: "./",
    plugins: [react()],
    build: {
      outDir,
      emptyOutDir: false,
      target: "chrome116",
      chunkSizeWarningLimit: 2000,
      rollupOptions: { input: join(root, "sidepanel.html") },
    },
  });

  for (const [entry, format, file] of [
    ["src/background.ts", "es", "background.js"],
    ["src/content.ts", "iife", "content.js"],
  ]) {
    await build({
      ...common,
      build: {
        outDir,
        emptyOutDir: false,
        target: "chrome116",
        minify: true,
        lib: {
          entry: join(root, entry),
          formats: [format],
          name: "CodexDeckContent",
          fileName: () => file,
        },
        rollupOptions: { output: { inlineDynamicImports: true } },
      },
    });
  }

  const manifest = JSON.parse(
    readFileSync(join(root, "manifest.json"), "utf8"),
  );
  writeFileSync(
    join(outDir, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  cpSync(join(root, "icons"), join(outDir, "icons"), { recursive: true });
  return outDir;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const option = (name) => {
    const index = process.argv.indexOf(name);
    return index > 0 ? process.argv[index + 1] : undefined;
  };
  const port = option("--port");
  buildExtension({
    outDir: option("--out"),
    port: port ? Number(port) : undefined,
  }).then(
    (directory) => console.log(directory),
    (error) => {
      console.error(error);
      process.exit(1);
    },
  );
}
