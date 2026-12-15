#!/usr/bin/env node
// Builds "Codex Deck Computer Use.app" from native/computer-use (Swift) on
// macOS, signs it and, with --install, puts it in ~/Applications.
//
//   node scripts/build-computer-use.mjs [--install] [--out DIR] [--hash]
//   node scripts/build-computer-use.mjs --signing-status | --setup-signing
//
// Prints one JSON line: { appPath, installedPath?, sourceHash, version, signing }.
// --hash only prints { sourceHash } (Codex Deck compares it with the
// installed app's CodexDeckSourceHash to offer updates).
//
// Signing: macOS ties Accessibility and Screen Recording to the app's
// designated requirement. Signed ad hoc, that is the build's own hash, so
// every update needs the permissions again. With the local signing identity
// (created once by --setup-signing, when the user asks for it in Settings),
// it is "this bundle id, signed by this certificate", which every later build
// on this Mac meets, so the permissions carry over. The certificate is
// self-signed and not trusted system-wide; codesign and TCC need no trust,
// only the same certificate.
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const packageDir = join(root, "native", "computer-use");
export const APP_NAME = "Codex Deck Computer Use";
export const BUNDLE_ID = "dev.codexdeck.computer-use";
export const EXECUTABLE = "codex-deck-cu";
const VERSION = "2.0.0";
const compiler = createRequire(import.meta.url).resolve("typescript");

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
  hash.update(readFileSync(compiler));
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

/** The certificate --setup-signing creates in the login keychain. */
export const SIGNING_NAME = "Codex Deck Computer Use (local signing)";

/** Picks our identity's SHA-1 out of `security find-identity` output. */
export function findIdentityIn(listing, name = SIGNING_NAME) {
  for (const line of listing.split("\n")) {
    const match = /^\s*\d+\)\s+([0-9A-F]{40})\s+"([^"]+)"/.exec(line);
    if (match && match[2] === name) return match[1];
  }
  return null;
}

/**
 * The local signing identity's SHA-1, or null when there is none. Looks in
 * the keychain search list, or only in `keychain` (tests use a throwaway one).
 */
export function signingIdentity({ keychain } = {}) {
  if (process.platform !== "darwin") return null;
  try {
    // Without -v: the self-signed certificate is not trusted, and need not be.
    return findIdentityIn(
      run("/usr/bin/security", [
        "find-identity",
        "-p",
        "codesigning",
        ...(keychain ? [keychain] : []),
      ]),
    );
  } catch {
    return null;
  }
}

/**
 * Creates the local signing identity: a self-signed code-signing certificate
 * whose private key goes into the login keychain (or `keychain`), usable by
 * codesign only (other apps must ask). Only run when the user asks for it.
 */
export function createSigningIdentity({ keychain: target } = {}) {
  if (process.platform !== "darwin")
    throw new Error("Signing is only needed on macOS.");
  const existing = signingIdentity({ keychain: target });
  if (existing)
    return { identity: existing, created: false, name: SIGNING_NAME };
  const keychain =
    target ??
    run("/usr/bin/security", ["default-keychain", "-d", "user"])
      .trim()
      .replace(/^"|"$/g, "");
  const work = mkdtempSync(join(tmpdir(), "codex-deck-signing-"));
  try {
    const key = join(work, "key.pem");
    const certificate = join(work, "certificate.pem");
    const bundle = join(work, "identity.p12");
    // A throwaway password for the moment the key travels to the keychain.
    const password = randomBytes(24).toString("hex");
    // macOS's own LibreSSL: its PKCS#12 format is the one `security` reads.
    run("/usr/bin/openssl", [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "3650",
      "-keyout",
      key,
      "-out",
      certificate,
      "-subj",
      `/CN=${SIGNING_NAME}`,
      "-addext",
      "keyUsage=critical,digitalSignature",
      "-addext",
      "extendedKeyUsage=critical,codeSigning",
      "-addext",
      "basicConstraints=critical,CA:false",
    ]);
    run("/usr/bin/openssl", [
      "pkcs12",
      "-export",
      "-inkey",
      key,
      "-in",
      certificate,
      "-out",
      bundle,
      "-name",
      SIGNING_NAME,
      "-passout",
      `pass:${password}`,
    ]);
    run("/usr/bin/security", [
      "import",
      bundle,
      "-k",
      keychain,
      "-P",
      password,
      "-T",
      "/usr/bin/codesign",
    ]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  const identity = signingIdentity({ keychain: target });
  if (!identity)
    throw new Error(
      "The signing certificate was imported but cannot be found.",
    );
  return { identity, created: true, name: SIGNING_NAME };
}

/**
 * Signs the app with the local identity when there is one, else ad hoc. If
 * the identity cannot be used (the keychain prompt was declined), the build
 * still completes ad hoc and says why.
 */
function sign(app) {
  const adHoc = () =>
    run("/usr/bin/codesign", [
      "--force",
      "--sign",
      "-",
      "--identifier",
      BUNDLE_ID,
      app,
    ]);
  const identity = signingIdentity();
  if (!identity) {
    adHoc();
    return { signing: "adhoc" };
  }
  try {
    run("/usr/bin/codesign", [
      "--force",
      "--sign",
      identity,
      "--identifier",
      BUNDLE_ID,
      app,
    ]);
    return { signing: "local" };
  } catch (error) {
    adHoc();
    return {
      signing: "adhoc",
      signingError: `Could not sign with "${SIGNING_NAME}" (${
        String(error?.stderr ?? error)
          .trim()
          .split("\n")[0]
      }); signed ad hoc instead.`,
    };
  }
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
  const resources = join(contents, "Resources");
  cpSync(
    join(packageDir, "Sources", "CodexDeckCU", "Runtime"),
    join(resources, "Runtime"),
    { recursive: true },
  );
  cpSync(compiler, join(resources, "typescript.js"));
  for (const file of ["LICENSE.txt", "ThirdPartyNoticeText.txt"]) {
    cpSync(
      join(dirname(compiler), "..", file),
      join(resources, `TypeScript-${file}`),
    );
  }
  writeFileSync(join(contents, "Info.plist"), plist(hash));
  writeFileSync(join(contents, "PkgInfo"), "APPL????");
  buildIcon(join(contents, "MacOS", EXECUTABLE), join(contents, "Resources"));
  const signed = sign(app);

  const result = {
    appPath: app,
    sourceHash: hash,
    version: VERSION,
    ...signed,
  };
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
    } else if (args.includes("--signing-status")) {
      console.log(
        JSON.stringify({ identity: signingIdentity(), name: SIGNING_NAME }),
      );
    } else if (args.includes("--setup-signing")) {
      console.log(JSON.stringify(createSigningIdentity()));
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
