import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { translateTextInChunks } from "./translation-chunks";
import {
  DEFAULT_TRANSLATION_PROMPT,
  type TranslationBackend,
} from "../../api/translation-settings";

const COMMAND_TIMEOUT_MS = 120_000;
const MACOS_RUN_TIMEOUT_MS = 60_000;
const MACOS_COMPILE_TIMEOUT_MS = 180_000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

/** Thrown when no translation backend can serve the request (HTTP 503). */
export class TranslationUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TranslationUnavailableError";
  }
}

/** Sends one chunk to a Codex Deck chat provider and returns its reply. */
export type ProviderTranslator = (input: {
  providerId: string;
  /** The system prompt. */
  instructions: string;
  text: string;
  onProgress?: (text: string) => void;
  signal?: AbortSignal;
}) => Promise<string>;

export interface TranslateTextOptions {
  text: string;
  inputLang: string;
  outputLang: string;
  /**
   * Which backend translates. Defaults to `command` when one is given,
   * otherwise macOS built-in.
   */
  backend?: TranslationBackend;
  /** `translation_command` from the config file. */
  command?: string;
  /** `translation_provider`: a chat provider id (`llm:<uuid>`). */
  provider?: string;
  /** `translation_prompt`: the provider's system prompt. */
  prompt?: string;
  /** Sends a chunk to a chat provider; without it, providers are unavailable. */
  translateWithProvider?: ProviderTranslator;
  /** Receives accumulated output as the translation backend produces it. */
  onProgress?: (text: string) => void;
  signal?: AbortSignal;
  /** Injectable for tests; defaults to `process.platform`. */
  platform?: NodeJS.Platform;
}

const CHOOSE_BACKEND_HINT =
  "Choose a translation command or chat provider in Settings → Translation, or set translation_backend in the codex-deck config.toml.";

/**
 * Translates `text` from `inputLang` to `outputLang` with the selected
 * backend: a `translation_command` template (any platform), a Codex Deck chat
 * provider (any platform), or the macOS built-in Translation framework
 * (darwin only). Throws TranslationUnavailableError when the backend cannot
 * serve the request.
 */
export async function translateText(
  options: TranslateTextOptions,
): Promise<string> {
  options.signal?.throwIfAborted();
  const text = options.text;
  if (!text.trim()) {
    throw new Error("text must be a non-empty string");
  }
  const command = options.command?.trim();
  const backend = options.backend ?? (command ? "command" : "macos");
  const translateChunk = selectBackend(backend, options, command);
  return translateTextInChunks(text, translateChunk, options.onProgress);
}

function selectBackend(
  backend: TranslationBackend,
  options: TranslateTextOptions,
  command: string | undefined,
): (chunk: string, onProgress?: (text: string) => void) => Promise<string> {
  const { inputLang, outputLang, signal } = options;
  if (backend === "command") {
    if (!command) {
      throw new TranslationUnavailableError(
        "Translation is set to run a command, but translation_command is empty. Enter a command in Settings → Translation.",
      );
    }
    return (chunk, onProgress) =>
      translateWithCommand(
        command,
        chunk,
        inputLang,
        outputLang,
        onProgress,
        signal,
      );
  }
  if (backend === "provider") {
    const providerId = options.provider?.trim();
    const translateWithProvider = options.translateWithProvider;
    if (!providerId) {
      throw new TranslationUnavailableError(
        "Translation is set to use a chat provider, but none is chosen. Choose one in Settings → Translation.",
      );
    }
    if (!translateWithProvider) {
      throw new TranslationUnavailableError(
        "Chat provider translation is not available in this Codex Deck process.",
      );
    }
    const instructions = options.prompt?.trim()
      ? options.prompt
      : DEFAULT_TRANSLATION_PROMPT;
    return (chunk, onProgress) =>
      translateWithProvider({
        providerId,
        instructions,
        text: chunk,
        onProgress,
        signal,
      });
  }
  if ((options.platform ?? process.platform) !== "darwin") {
    throw new TranslationUnavailableError(
      `macOS built-in translation is not available on this platform. ${CHOOSE_BACKEND_HINT}`,
    );
  }
  return (chunk, onProgress) =>
    translateWithMacOSBuiltIn(chunk, inputLang, outputLang, onProgress, signal);
}

/** Wraps a value in single quotes so it is one safe shell word. */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Substitutes $PROMPT / $INPUT_LANG / $OUTPUT_LANG (and ${...} forms) with
 * shell-escaped values so the configured template stays safe to run via sh.
 */
export function expandTranslationCommand(
  template: string,
  vars: { prompt: string; inputLang: string; outputLang: string },
): string {
  return template.replace(
    /\$(?:\{(PROMPT|INPUT_LANG|OUTPUT_LANG)\}|(PROMPT|INPUT_LANG|OUTPUT_LANG))/g,
    (_match, braced: string | undefined, plain: string | undefined) => {
      const name = braced ?? plain;
      if (name === "PROMPT") {
        return shellQuote(vars.prompt);
      }
      if (name === "INPUT_LANG") {
        return shellQuote(vars.inputLang);
      }
      return shellQuote(vars.outputLang);
    },
  );
}

/** Git for Windows normally puts only its cmd folder on PATH. */
function windowsShell(): string {
  for (const entry of (process.env.PATH ?? "").split(delimiter)) {
    const dir = entry.replace(/^"(.*)"$/, "$1");
    if (!dir) continue;
    const shell = join(dir, "sh.exe");
    if (existsSync(shell)) return shell;
    if (!existsSync(join(dir, "git.exe"))) continue;
    for (const bin of ["bin", "usr/bin"]) {
      const candidate = resolve(dir, "..", bin, "sh.exe");
      if (existsSync(candidate)) return candidate;
    }
  }
  throw new TranslationUnavailableError(
    "Command translation needs sh.exe. Install Git for Windows on PATH or select a chat provider in Settings → Translation.",
  );
}

async function translateWithCommand(
  command: string,
  text: string,
  inputLang: string,
  outputLang: string,
  onProgress?: (text: string) => void,
  signal?: AbortSignal,
): Promise<string> {
  const expanded = expandTranslationCommand(command, {
    prompt: text,
    inputLang,
    outputLang,
  });
  // Send the script over stdin on Windows. Quoting a long chunk can exceed
  // CreateProcess's command-line limit and exposes the text to process lists.
  const windows = process.platform === "win32";
  const { stdout, stderr } = await runProcess(
    windows ? windowsShell() : "/bin/sh",
    windows ? ["-s"] : ["-c", expanded],
    {
      input: windows ? expanded + "\n" : undefined,
      timeoutMs: COMMAND_TIMEOUT_MS,
      onStdout: onProgress,
      signal,
    },
  );
  const translated = stdout.replace(/\n+$/, "");
  if (!translated) {
    const detail = stderr.trim().slice(-300);
    throw new Error(
      `translation command produced no output${detail ? `: ${detail}` : ""}`,
    );
  }
  return translated;
}

interface ProcessResult {
  stdout: string;
  stderr: string;
}

interface MacOSTranslationBackend {
  binaryExists: (path: string) => boolean;
  compileBinary: () => Promise<string>;
  runProcess: typeof runProcess;
}

function runProcess(
  file: string,
  args: string[],
  options: {
    input?: string;
    timeoutMs: number;
    onStdout?: (text: string) => void;
    signal?: AbortSignal;
  },
): Promise<ProcessResult> {
  options.signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const fail = (error: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", aborted);
      child.kill("SIGKILL");
      reject(error);
    };
    const timer = setTimeout(() => {
      fail(
        new Error(`process timed out after ${options.timeoutMs}ms: ${file}`),
      );
    }, options.timeoutMs);
    const aborted = () => fail(new Error("Translation plugin stopped."));
    options.signal?.addEventListener("abort", aborted, { once: true });
    if (options.signal?.aborted) aborted();
    child.stdout.setEncoding("utf-8");
    child.stderr.setEncoding("utf-8");
    child.stdout.on("data", (chunk: string) => {
      if (settled) return;
      stdout += chunk;
      if (stdout.length > MAX_OUTPUT_BYTES) {
        fail(new Error(`process output exceeded limit: ${file}`));
        return;
      }
      options.onStdout?.(stdout);
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      fail(error);
    });
    child.on("close", (code, signal) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", aborted);
      if (code === 0) {
        resolve({ stdout, stderr });
        return;
      }
      const detail = (stderr.trim() || stdout.trim()).slice(-500);
      reject(
        new Error(
          `process exited with ${signal ?? `code ${code}`}: ${file}${detail ? ` — ${detail}` : ""}`,
        ),
      );
    });
    child.stdin.on("error", () => {
      // Ignore EPIPE when the child exits before consuming stdin.
    });
    if (options.input !== undefined) {
      child.stdin.write(options.input);
    }
    child.stdin.end();
  });
}

/**
 * Swift helper using the macOS built-in Translation framework. Reads
 * `<sourceLang> <targetLang>` from argv and the text to translate from
 * stdin, then prints the translated text to stdout.
 */
const MACOS_TRANSLATE_SWIFT_SOURCE = `import Foundation
import Translation

enum TranslateCLIError: LocalizedError {
  case message(String)

  var errorDescription: String? {
    switch self {
    case .message(let text):
      return text
    }
  }
}

@main
struct CodexDeckTranslateCLI {
  static func main() async {
    do {
      let args = CommandLine.arguments
      guard args.count >= 3 else {
        throw TranslateCLIError.message(
          "usage: codex-deck-translate <sourceLang> <targetLang> (text on stdin)"
        )
      }
      let inputData = FileHandle.standardInput.readDataToEndOfFile()
      guard let text = String(data: inputData, encoding: .utf8), !text.isEmpty else {
        throw TranslateCLIError.message("stdin must contain UTF-8 text")
      }
      if #available(macOS 15, *) {
        let source = Locale.Language(identifier: args[1])
        let target = Locale.Language(identifier: args[2])
        let status = await LanguageAvailability().status(from: source, to: target)
        switch status {
        case .installed:
          break
        case .supported:
          throw TranslateCLIError.message(
            "macOS built-in translation supports \\(args[1]) -> \\(args[2]) but the language model is not installed. Download it in System Settings > General > Translation, or set translation_command in the codex-deck config.toml."
          )
        case .unsupported:
          throw TranslateCLIError.message(
            "macOS built-in translation does not support \\(args[1]) -> \\(args[2]). Set translation_command in the codex-deck config.toml instead."
          )
        @unknown default:
          break
        }
        let session = TranslationSession(installedSource: source, target: target)
        let response = try await session.translate(text)
        FileHandle.standardOutput.write(Data(response.targetText.utf8))
      } else {
        throw TranslateCLIError.message(
          "macOS built-in translation requires macOS 15 or later"
        )
      }
    } catch {
      FileHandle.standardError.write(
        Data("translation failed: \\(error.localizedDescription)\\n".utf8)
      )
      Foundation.exit(1)
    }
  }
}
`;

let macOSBinaryPromise: Promise<string> | null = null;
let macOSTranslationBackend: MacOSTranslationBackend = {
  binaryExists: existsSync,
  compileBinary: compileMacOSTranslateBinary,
  runProcess,
};

export function setMacOSTranslationBackendForTests(
  backend: MacOSTranslationBackend | null,
): void {
  macOSTranslationBackend = backend ?? {
    binaryExists: existsSync,
    compileBinary: compileMacOSTranslateBinary,
    runProcess,
  };
  macOSBinaryPromise = null;
}

async function getMacOSTranslateBinary(): Promise<string> {
  while (true) {
    const binaryPromise =
      macOSBinaryPromise ?? macOSTranslationBackend.compileBinary();
    macOSBinaryPromise = binaryPromise;

    try {
      const binaryPath = await binaryPromise;
      if (macOSTranslationBackend.binaryExists(binaryPath)) {
        return binaryPath;
      }
    } catch (error) {
      if (macOSBinaryPromise === binaryPromise) {
        // Allow a later request to retry the compile.
        macOSBinaryPromise = null;
      }
      throw error;
    }

    // macOS can clean its temporary directory while a long-running daemon is
    // still using it. Drop the stale resolved promise and rebuild the helper.
    if (macOSBinaryPromise === binaryPromise) {
      macOSBinaryPromise = null;
    }
  }
}

function isMissingExecutableError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

async function compileMacOSTranslateBinary(): Promise<string> {
  const hash = createHash("sha1")
    .update(MACOS_TRANSLATE_SWIFT_SOURCE)
    .digest("hex")
    .slice(0, 16);
  const binaryPath = join(tmpdir(), `codex-deck-translate-${hash}`);
  if (existsSync(binaryPath)) {
    return binaryPath;
  }
  const sourcePath = `${binaryPath}.swift`;
  writeFileSync(sourcePath, MACOS_TRANSLATE_SWIFT_SOURCE, "utf-8");
  try {
    await runProcess(
      "swiftc",
      ["-O", "-parse-as-library", sourcePath, "-o", binaryPath],
      { timeoutMs: MACOS_COMPILE_TIMEOUT_MS },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new TranslationUnavailableError(
      `Failed to build the macOS built-in translation helper (needs Xcode Command Line Tools). Choose a translation command or chat provider in Settings → Translation instead. Detail: ${message}`,
    );
  }
  try {
    unlinkSync(sourcePath);
  } catch {
    // Best-effort cleanup only.
  }
  return binaryPath;
}

async function translateWithMacOSBuiltIn(
  text: string,
  inputLang: string,
  outputLang: string,
  onProgress?: (text: string) => void,
  signal?: AbortSignal,
): Promise<string> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const binaryPath = await getMacOSTranslateBinary();
    signal?.throwIfAborted();
    try {
      const { stdout } = await macOSTranslationBackend.runProcess(
        binaryPath,
        [inputLang, outputLang],
        {
          input: text,
          timeoutMs: MACOS_RUN_TIMEOUT_MS,
          onStdout: onProgress,
          signal,
        },
      );
      const translated = stdout.replace(/\n+$/, "");
      if (!translated) {
        throw new Error("macOS built-in translation produced no output");
      }
      return translated;
    } catch (error) {
      if (attempt === 0 && isMissingExecutableError(error)) {
        // The temp file can disappear after getMacOSTranslateBinary checks it
        // but before spawn opens it. Invalidate the cache and retry once.
        macOSBinaryPromise = null;
        continue;
      }
      throw error;
    }
  }

  throw new Error("macOS built-in translation helper is unavailable");
}
