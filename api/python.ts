import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

/** The Windows Store's python.exe alias can precede a real interpreter. */
export function pythonExecutable(env: NodeJS.ProcessEnv = process.env): string {
  if (env.PYTHON_BIN?.trim()) return env.PYTHON_BIN.trim();
  if (process.platform !== "win32") return "python3";
  const directories = (env.PATH ?? env.Path ?? "")
    .split(delimiter)
    .map((dir) => dir.trim().replace(/^"(.*)"$/, "$1"))
    .filter((dir) => dir && !/[\\/]WindowsApps[\\/]?$/i.test(dir));
  for (const name of ["python.exe", "python3.exe", "py.exe"]) {
    for (const dir of directories) {
      const path = join(dir, name);
      if (existsSync(path)) return path;
    }
  }
  // Keep Store installations usable when they are the only interpreter.
  return "python";
}
