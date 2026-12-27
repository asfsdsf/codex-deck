import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "tsup";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DTS_PATH = join(ROOT, "dist", "plugin-sdk", "index.d.ts");

const COMPONENT_TYPE_SHIM = `/** Structural stand-in for React's ComponentType so plugins typecheck without @types/react. */
type ComponentType<P = Record<string, never>> =
  | ((props: P) => unknown)
  | (new (props: P) => { render(): unknown });`;

process.chdir(ROOT);
await build({
  entry: { index: "plugin-sdk/entry.ts" },
  outDir: "dist/plugin-sdk",
  format: ["esm"],
  dts: true,
  tsconfig: "tsconfig.sdk.json",
  external: ["react", "hono"],
});

const original = await readFile(DTS_PATH, "utf8");
const updated = original.replace(
  /^import\s+\{\s*ComponentType\s*\}\s+from\s+['"]react['"];?\r?\n/m,
  `${COMPONENT_TYPE_SHIM}\n`,
);
if (/from\s+['"]react['"]/.test(updated)) {
  throw new Error(
    `Expected ${DTS_PATH} to have no remaining 'react' imports after bundling.`,
  );
}
if (updated !== original) {
  await writeFile(DTS_PATH, updated, "utf8");
}
