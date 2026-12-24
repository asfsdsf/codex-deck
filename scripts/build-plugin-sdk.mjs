import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DTS_PATH = join(ROOT, "dist", "plugin-sdk", "index.d.ts");

const COMPONENT_TYPE_SHIM = `/** Structural stand-in for React's ComponentType so plugins typecheck without @types/react. */
type ComponentType<P = Record<string, never>> =
  | ((props: P) => unknown)
  | (new (props: P) => { render(): unknown });`;

const tsupBin = join(
  ROOT,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "tsup.cmd" : "tsup",
);

execFileSync(
  tsupBin,
  [
    "--entry.index",
    "plugin-sdk/entry.ts",
    "--out-dir",
    "dist/plugin-sdk",
    "--format",
    "esm",
    "--dts",
    "--tsconfig",
    "tsconfig.sdk.json",
    "--external",
    "react",
    "--external",
    "hono",
  ],
  { cwd: ROOT, stdio: "inherit" },
);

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
