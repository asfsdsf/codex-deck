import { plainRolloutPath, resolveRolloutSource } from "./rollout-files";
import { pathKey } from "./path-utils";
import { constants } from "node:fs";
import { access, readFile, stat } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { delimiter, isAbsolute, join, relative, resolve } from "node:path";
import { spawn } from "node:child_process";
import { promisify } from "node:util";
import * as zlib from "node:zlib";
import { decompress as decompressZstdInJs } from "fzstd";
import type {
  SessionContentSearchCommand,
  SessionContentSearchResponse,
  SessionSearchFileEntry,
} from "./storage";

const SEARCH_COMMANDS: readonly SessionContentSearchCommand[] = [
  "rg",
  "ag",
  "ack",
  "grep",
];
const SEARCH_TIMEOUT_MS = 60_000;
const MAX_STDOUT_BYTES = 8 * 1024 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;
/** Rollout items carrying moderation metadata may hide answer text from the UI. */
const MODERATION_KEY = '"moderation"';
const ROLLOUT_SCAN_CONCURRENCY = Math.max(
  2,
  Math.min(8, availableParallelism()),
);

// Native zstd (Node 22.15+/23.8+) decodes on the libuv thread pool and is
// roughly 15x faster than the pure-JS decoder kept as a fallback.
const decompressZstdNatively =
  typeof zlib.zstdDecompress === "function"
    ? promisify(zlib.zstdDecompress)
    : null;

export class SessionSearchCommandUnavailableError extends Error {
  constructor() {
    super("Deep search requires rg, ag, ack, or grep on PATH.");
    this.name = "SessionSearchCommandUnavailableError";
  }
}

interface SearchProcessResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

type IsExecutable = (filePath: string) => Promise<boolean>;
type ExecuteSearchProcess = (
  command: SessionContentSearchCommand,
  args: string[],
  cwd: string,
  signal?: AbortSignal,
) => Promise<SearchProcessResult>;

interface SearchSessionContentOptions {
  query: string;
  searchRoot: string;
  sessionFiles: SessionSearchFileEntry[];
  signal?: AbortSignal;
}

interface SearchSessionContentDependencies {
  pathValue?: string;
  isExecutable?: IsExecutable;
  executeSearchProcess?: ExecuteSearchProcess;
}

async function isExecutableFile(filePath: string): Promise<boolean> {
  try {
    await access(filePath, constants.X_OK);
    return (await stat(filePath)).isFile();
  } catch {
    return false;
  }
}

export async function detectSessionSearchCommand(
  pathValue: string = process.env.PATH ?? "",
  isExecutable: IsExecutable = isExecutableFile,
): Promise<SessionContentSearchCommand | null> {
  return (await findSearchCommand(pathValue, isExecutable))?.command ?? null;
}

async function findSearchCommand(
  pathValue: string = process.env.PATH ?? "",
  isExecutable: IsExecutable = isExecutableFile,
) {
  const pathDirectories = pathValue
    .split(delimiter)
    .filter(Boolean)
    .map((entry) =>
      process.platform === "win32" ? entry.replace(/^"(.*)"$/, "$1") : entry,
    );

  for (const command of SEARCH_COMMANDS) {
    for (const directory of pathDirectories) {
      const file = join(
        directory,
        process.platform === "win32" ? command + ".exe" : command,
      );
      if (await isExecutable(file)) {
        return { command, executable: resolve(file) };
      }
    }
  }

  return null;
}

export function buildSessionSearchArgs(
  command: SessionContentSearchCommand,
  query: string,
): string[] {
  switch (command) {
    case "rg":
      return [
        "--files-with-matches",
        "--fixed-strings",
        "--ignore-case",
        "--glob",
        "*.jsonl",
        "--",
        query,
        ".",
      ];
    case "ag":
      return [
        "--files-with-matches",
        "--literal",
        "--ignore-case",
        "--file-search-regex",
        "\\.jsonl$",
        "--",
        query,
        ".",
      ];
    case "ack":
      return [
        "--noenv",
        "--files-with-matches",
        "--literal",
        "--ignore-case",
        "--type-set=codexsession:ext:jsonl",
        "--type=codexsession",
        "--",
        query,
        ".",
      ];
    case "grep":
      return ["-R", "-l", "-F", "-i", "--include=*.jsonl", "--", query, "."];
  }
}

function appendOutput(
  chunks: Buffer[],
  chunk: Buffer,
  currentBytes: number,
  maxBytes: number,
): number {
  const remaining = maxBytes - currentBytes;
  if (remaining <= 0) {
    return currentBytes;
  }
  chunks.push(chunk.length <= remaining ? chunk : chunk.subarray(0, remaining));
  return currentBytes + Math.min(chunk.length, remaining);
}

async function executeSearchProcess(
  command: string,
  args: string[],
  cwd: string,
  signal?: AbortSignal,
): Promise<SearchProcessResult> {
  if (signal?.aborted) {
    throw new Error("Deep search was cancelled.");
  }

  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;

    const cleanup = () => {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", handleAbort);
    };
    const finishWithError = (error: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(error);
    };
    const handleAbort = () => {
      child.kill();
      finishWithError(new Error("Deep search was cancelled."));
    };
    const timeout = setTimeout(() => {
      child.kill();
      finishWithError(new Error("Deep search timed out."));
    }, SEARCH_TIMEOUT_MS);

    signal?.addEventListener("abort", handleAbort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBytes = appendOutput(
        stdoutChunks,
        chunk,
        stdoutBytes,
        MAX_STDOUT_BYTES,
      );
      if (stdoutBytes >= MAX_STDOUT_BYTES) {
        child.kill();
        finishWithError(new Error("Deep search returned too many matches."));
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrBytes = appendOutput(
        stderrChunks,
        chunk,
        stderrBytes,
        MAX_STDERR_BYTES,
      );
    });
    child.on("error", (error) => finishWithError(error));
    child.on("close", (exitCode) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolvePromise({
        exitCode: exitCode ?? 2,
        stdout: Buffer.concat(stdoutChunks).toString("utf-8"),
        stderr: Buffer.concat(stderrChunks).toString("utf-8"),
      });
    });
  });
}

async function directoryExists(directoryPath: string): Promise<boolean> {
  try {
    return (await stat(directoryPath)).isDirectory();
  } catch {
    return false;
  }
}

export interface SessionContentSearchResult extends SessionContentSearchResponse {
  /**
   * Matched sessions whose rollout carries moderation metadata. Only these can
   * hide matched answer text from the UI, so only these need a parsed check.
   */
  moderatedSessionIds: string[];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/**
 * Builds a case-insensitive literal matcher over raw rollout bytes without
 * allocating a lower-cased copy of each file. ASCII queries decode as latin1,
 * which is cheaper than UTF-8 and cannot fold non-ASCII bytes onto ASCII
 * letters in non-Unicode regular expressions.
 */
export function createRolloutContentMatcher(
  query: string,
): (content: Buffer) => boolean {
  const ascii = /^\p{ASCII}*$/u.test(query);
  const pattern = new RegExp(escapeRegExp(query), ascii ? "i" : "iu");
  const encoding: BufferEncoding = ascii ? "latin1" : "utf8";
  return (content) => pattern.test(content.toString(encoding));
}

/** Reads a rollout for searching without touching the shared decode cache. */
async function readRolloutForSearch(source: string): Promise<Buffer> {
  const content = await readFile(source);
  if (!source.endsWith(".zst")) {
    return content;
  }
  if (decompressZstdNatively) {
    try {
      return await decompressZstdNatively(content);
    } catch {
      // Fall through to the JS decoder, which tolerates the same inputs the
      // history reader accepts.
    }
  }
  return Buffer.from(decompressZstdInJs(content));
}

function isWithinDirectory(directory: string, filePath: string): boolean {
  const relativePath = relative(directory, filePath);
  return (
    relativePath !== "" &&
    !relativePath.startsWith("..") &&
    !isAbsolute(relativePath)
  );
}

async function forEachWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  let nextIndex = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (nextIndex < items.length) {
        signal?.throwIfAborted();
        const index = nextIndex++;
        await worker(items[index], index);
      }
    }),
  );
}

export async function searchSessionContent(
  options: SearchSessionContentOptions,
  dependencies: SearchSessionContentDependencies = {},
): Promise<SessionContentSearchResult> {
  const tool = await findSearchCommand(
    dependencies.pathValue,
    dependencies.isExecutable,
  );
  if (!tool && process.platform !== "win32") {
    throw new SessionSearchCommandUnavailableError();
  }

  const searchRoot = resolve(options.searchRoot);
  const searchRootExists = await directoryExists(searchRoot);
  // Map both representations so tool output for a plain file still resolves
  // when the index points at a compressed path, and vice versa.
  const sessionIdByPlainPath = new Map(
    options.sessionFiles.map(({ sessionId, filePath }) => [
      pathKey(plainRolloutPath(filePath)),
      sessionId,
    ]),
  );

  const searchPlainRollouts = async (query: string): Promise<Set<string>> => {
    const sessionIds = new Set<string>();
    if (!tool || !searchRootExists) {
      return sessionIds;
    }
    const { command, executable } = tool;
    const args = buildSessionSearchArgs(command, query);
    const result = dependencies.executeSearchProcess
      ? await dependencies.executeSearchProcess(
          command,
          args,
          searchRoot,
          options.signal,
        )
      : await executeSearchProcess(
          executable,
          args,
          searchRoot,
          options.signal,
        );
    if (result.exitCode !== 0 && result.exitCode !== 1) {
      const details = result.stderr.trim();
      throw new Error(
        details
          ? `Deep search with ${command} failed: ${details}`
          : `Deep search with ${command} failed with exit code ${result.exitCode}.`,
      );
    }
    for (const outputPath of result.stdout.split(/\r?\n/u)) {
      const trimmedPath = outputPath.trim();
      if (!trimmedPath) {
        continue;
      }
      const absolutePath = isAbsolute(trimmedPath)
        ? resolve(trimmedPath)
        : resolve(searchRoot, trimmedPath);
      const sessionId = sessionIdByPlainPath.get(pathKey(absolutePath));
      if (sessionId) {
        sessionIds.add(sessionId);
      }
    }
    return sessionIds;
  };

  // Search tools only scan plain JSONL under the search root. Everything else
  // (compressed rollouts, including ones compressed since indexing, and plain
  // rollouts outside the root) is read here, several files at a time. On a
  // stock Windows install without grep or rg, include plain rollouts too.
  const matchesQuery = createRolloutContentMatcher(options.query);
  const scannedMatches: Array<{ index: number; moderated: boolean }> = [];
  // Stop decoding as soon as the request is cancelled or a tool run fails.
  const scanController = new AbortController();
  const stopScan = () => scanController.abort(options.signal?.reason);
  if (options.signal?.aborted) {
    stopScan();
  }
  options.signal?.addEventListener("abort", stopScan, { once: true });
  const scanRollouts = () =>
    forEachWithConcurrency(
      options.sessionFiles,
      ROLLOUT_SCAN_CONCURRENCY,
      async (entry, index) => {
        const source = await resolveRolloutSource(entry.filePath).catch(
          () => null,
        );
        if (
          !source ||
          (tool &&
            !source.endsWith(".zst") &&
            searchRootExists &&
            isWithinDirectory(searchRoot, resolve(source)))
        ) {
          return;
        }
        // One unreadable or corrupt rollout must not fail the whole search.
        const content = await readRolloutForSearch(source).catch(() => null);
        if (content && matchesQuery(content)) {
          scannedMatches.push({
            index,
            moderated: content.includes(MODERATION_KEY),
          });
        }
      },
      scanController.signal,
    );

  let plainMatches: Set<string>;
  let plainModerated: Set<string>;
  try {
    [plainMatches, plainModerated] = await Promise.all([
      searchPlainRollouts(options.query),
      searchPlainRollouts(MODERATION_KEY),
      scanRollouts(),
    ]);
  } catch (error) {
    scanController.abort(error);
    throw error;
  } finally {
    options.signal?.removeEventListener("abort", stopScan);
  }

  const matchedSessionIds = new Set(plainMatches);
  const moderatedSessionIds = new Set(
    [...plainMatches].filter((sessionId) => plainModerated.has(sessionId)),
  );
  scannedMatches.sort((left, right) => left.index - right.index);
  for (const { index, moderated } of scannedMatches) {
    const { sessionId } = options.sessionFiles[index];
    matchedSessionIds.add(sessionId);
    if (moderated) {
      moderatedSessionIds.add(sessionId);
    }
  }

  return {
    query: options.query,
    command: tool?.command ?? "built-in search",
    sessionIds: [...matchedSessionIds],
    moderatedSessionIds: [...moderatedSessionIds],
  };
}
