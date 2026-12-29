import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Portable archives contain an AnyCPU helper. Source checkouts and npm
// installs can compile the same C# 5 sources with Windows' inbox compiler.
// Keep this cache off mapped drives and out of the source checkout.
export function helperPath() {
  const dir = fileURLToPath(new URL("./", import.meta.url));
  const filename = "codex-deck-cu.exe";
  const shipped = join(dir, filename);
  if (existsSync(shipped)) return shipped;
  if (process.platform !== "win32")
    throw Error("Computer use requires Windows.");
  const sources = [
    "Program.cs",
    "Windows.cs",
    "Accessibility.cs",
    "Input.cs",
    "Applications.cs",
    "ApplicationResolver.cs",
    "Permissions.cs",
    "Notifications.cs",
    "DesktopActivity.cs",
    "Capture.cs",
  ].map((file) => join(dir, file));
  const hash = createHash("sha256");
  for (const file of sources) hash.update(readFileSync(file));
  const cache = join(
    process.env.LOCALAPPDATA,
    "Codex Deck",
    "Computer Use",
    hash.digest("hex").slice(0, 20),
  );
  const target = join(cache, filename);
  if (existsSync(target)) return target;
  mkdirSync(cache, { recursive: true });
  const compiler = join(
    process.env.SystemRoot,
    "Microsoft.NET",
    "Framework64",
    "v4.0.30319",
  );
  const tmp = join(cache, randomUUID() + ".exe");
  try {
    execFileSync(
      join(compiler, "csc.exe"),
      [
        "/nologo",
        "/target:winexe",
        "/platform:anycpu",
        "/optimize+",
        "/out:" + tmp,
        "/reference:System.Web.Extensions.dll",
        "/reference:System.Drawing.dll",
        "/reference:System.Windows.Forms.dll",
        "/reference:Microsoft.CSharp.dll",
        "/reference:" + join(compiler, "System.Runtime.WindowsRuntime.dll"),
        ...[
          "System.Runtime",
          "System.Threading.Tasks",
          "System.Runtime.InteropServices.WindowsRuntime",
          "System.ObjectModel",
          "System.Runtime.InteropServices",
        ].map(
          (name) =>
            "/reference:" +
            join(
              process.env.SystemRoot,
              "Microsoft.NET/assembly/GAC_MSIL",
              name,
              "v4.0_4.0.0.0__b03f5f7f11d50a3a",
              name + ".dll",
            ),
        ),
        ...["Windows.Foundation", "Windows.Graphics", "Windows.Storage"].map(
          (name) =>
            "/reference:" +
            join(
              process.env.SystemRoot,
              "System32/WinMetadata",
              name + ".winmd",
            ),
        ),
        ...["UIAutomationClient", "UIAutomationTypes", "WindowsBase"].map(
          (name) => "/reference:" + join(compiler, "WPF", name + ".dll"),
        ),
        ...sources,
      ],
      { windowsHide: true, timeout: 30000, encoding: "utf8", stdio: "pipe" },
    );
    renameSync(tmp, target);
  } catch (error) {
    if (!existsSync(target))
      throw Error(
        "Windows helper build failed. Check .NET Framework 4.8. " +
          (error.stdout || error.message),
      );
  } finally {
    rmSync(tmp, { force: true });
  }
  return target;
}
