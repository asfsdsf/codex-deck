#!/usr/bin/env node
// Builds "Codex Deck Computer Use.app" from native/computer-use (Swift) on
// macOS, signs it ad hoc and, with --install, puts it in ~/Applications.
//
//   node scripts/build-computer-use.mjs [--install] [--out DIR] [--hash]
//
// Prints one JSON line: { appPath, installedPath?, sourceHash, version }.
// --hash only prints { sourceHash } (Codex Deck compares it with the
// installed app's CodexDeckSourceHash to offer updates).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const packageDir = join(root, "native", "computer-use");
export const APP_NAME = "Codex Deck Computer Use";
export const BUNDLE_ID = "dev.codexdeck.computer-use";
export const EXECUTABLE = "codex-deck-cu";
const VERSION = "1.0.0";

function walk(directory) {
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith("."))
    .flatMap((entry) => {
      const path = join(directory, entry.name);
      return entry.isDirectory() ? walk(path) : [path];
    })
    .sort();
}

/** Hash of the Swift sources and this script: changes when a rebuild is due. */
export function sourceHash() {
  const hash = createHash("sha256");
  const files = [
    join(packageDir, "Package.swift"),
    ...walk(join(packageDir, "Sources")),
    fileURLToPath(import.meta.url),
  ];
  for (const file of files) {
    hash.update(relative(root, file));
    hash.update("\0");
    hash.update(readFileSync(file));
    hash.update("\0");
  }
  return hash.digest("hex");
}

function plist(hash) {
  const entries = {
    CFBundleDevelopmentRegion: "en",
    CFBundleDisplayName: APP_NAME,
    CFBundleExecutable: EXECUTABLE,
    CFBundleIconFile: "AppIcon",
    CFBundleIdentifier: BUNDLE_ID,
    CFBundleInfoDictionaryVersion: "6.0",
    CFBundleName: APP_NAME,
    CFBundlePackageType: "APPL",
    CFBundleShortVersionString: VERSION,
    CFBundleVersion: hash.slice(0, 12),
    CodexDeckSourceHash: hash,
    LSMinimumSystemVersion: "14.0",
    LSUIElement: true,
    NSHighResolutionCapable: true,
    NSHumanReadableCopyright: "Codex Deck. Open source.",
  };
  const escape = (text) =>
    String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const body = Object.entries(entries)
    .map(
      ([key, value]) =>
        `  <key>${key}</key>\n  ${
          typeof value === "boolean"
            ? `<${value}/>`
            : `<string>${escape(value)}</string>`
        }`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${body}
</dict>
</plist>
`;
}

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
}

function buildIcon(binary, resources) {
  const iconset = join(tmpdir(), `codex-deck-cu-${process.pid}.iconset`);
  rmSync(iconset, { recursive: true, force: true });
  mkdirSync(iconset, { recursive: true });
  for (const size of [16, 32, 128, 256, 512]) {
    run(binary, [
      "render-icon",
      join(iconset, `icon_${size}x${size}.png`),
      String(size),
    ]);
    run(binary, [
      "render-icon",
      join(iconset, `icon_${size}x${size}@2x.png`),
      String(size * 2),
    ]);
  }
  run("/usr/bin/iconutil", [
    "-c",
    "icns",
    iconset,
    "-o",
    join(resources, "AppIcon.icns"),
  ]);
  rmSync(iconset, { recursive: true, force: true });
}

export function installedAppPath() {
  return join(homedir(), "Applications", `${APP_NAME}.app`);
}

export function build({ out, install } = {}) {
  if (process.platform !== "darwin")
    throw new Error("Codex Deck Computer Use builds on macOS only.");
  try {
    run("/usr/bin/xcrun", ["--find", "swift"]);
  } catch {
    throw new Error(
      "Swift is not available. Install the Xcode Command Line Tools: xcode-select --install",
    );
  }
  const hash = sourceHash();
  const scratch = join(
    homedir(),
    "Library",
    "Caches",
    "codex-deck",
    "computer-use-build",
  );
  mkdirSync(scratch, { recursive: true });
  const swiftArgs = [
    "build",
    "-c",
    "release",
    "--package-path",
    packageDir,
    "--scratch-path",
    scratch,
  ];
  run("/usr/bin/xcrun", ["swift", ...swiftArgs], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const binDir = run("/usr/bin/xcrun", [
    "swift",
    ...swiftArgs,
    "--show-bin-path",
  ]).trim();
  const binary = join(binDir, EXECUTABLE);
  if (!existsSync(binary)) throw new Error(`Build produced no ${binary}`);

  const outDir = out ?? join(root, "dist", "computer-use");
  const app = join(outDir, `${APP_NAME}.app`);
  rmSync(app, { recursive: true, force: true });
  const contents = join(app, "Contents");
  mkdirSync(join(contents, "MacOS"), { recursive: true });
  mkdirSync(join(contents, "Resources"), { recursive: true });
  cpSync(binary, join(contents, "MacOS", EXECUTABLE));
  writeFileSync(join(contents, "Info.plist"), plist(hash));
  writeFileSync(join(contents, "PkgInfo"), "APPL????");
  buildIcon(join(contents, "MacOS", EXECUTABLE), join(contents, "Resources"));
  run("/usr/bin/codesign", [
    "--force",
    "--sign",
    "-",
    "--identifier",
    BUNDLE_ID,
    app,
  ]);

  const result = { appPath: app, sourceHash: hash, version: VERSION };
  if (install) {
    const target = installedAppPath();
    mkdirSync(dirname(target), { recursive: true });
    // Stop a running helper so the new binary is the one that starts next.
    const oldBinary = join(target, "Contents", "MacOS", EXECUTABLE);
    if (existsSync(oldBinary)) {
      try {
        run(oldBinary, ["quit"], { timeout: 5000 });
      } catch {
        // not running
      }
    }
    rmSync(target, { recursive: true, force: true });
    run("/usr/bin/ditto", [app, target]);
    result.installedPath = target;
  }
  return result;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  try {
    if (args.includes("--hash")) {
      console.log(JSON.stringify({ sourceHash: sourceHash() }));
    } else {
      const outIndex = args.indexOf("--out");
      console.log(
        JSON.stringify(
          build({
            install: args.includes("--install"),
            out: outIndex >= 0 ? args[outIndex + 1] : undefined,
          }),
        ),
      );
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

// Keep statSync referenced for callers that import helpers only.
export const _stat = statSync;
