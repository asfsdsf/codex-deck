import { openRollout } from "./rollout-files";
import { createHash, randomUUID } from "node:crypto";
import {
  conversationMediaRef,
  isExternalMediaDataUrl,
  MIN_EXTERNAL_MEDIA_CHARS,
} from "./conversation-media-refs";
import { generatedImageDataUrl } from "./generated-images";
import {
  ConversationParserState,
  parseConversationTextChunk,
} from "./conversation-parser";
import {
  inheritedHistoryChanged,
  readInheritedHistory,
  type InheritedHistoryFile,
  type SessionFileResolver,
} from "./conversation-history";
import type {
  CodexAppServerEvent,
  ConversationMessage,
  ConversationMessageWindow,
  StreamResult,
} from "./storage";

interface ConversationIndex {
  identity: string;
  fileId: string;
  offset: number;
  size: number;
  mtimeMs: number;
  anchor: Buffer;
  parser: ConversationParserState;
  inheritedBytes: number;
  inheritedMessages: number;
  inheritedFiles: InheritedHistoryFile[];
  liveDiverged: boolean;
  minSafeOffset: number;
}

interface RememberedFileState {
  identity: string;
  fileId: string;
  offset: number;
  size: number;
  mtimeMs: number;
  anchor: Buffer;
  inheritedFiles: InheritedHistoryFile[];
  version: number;
  visibleCount: number;
  messageCount: number;
  liveDiverged: boolean;
  minSafeOffset: number;
}

// Bound retained histories, and coalesce simultaneous readers of the same file.
const indexes = new Map<string, ConversationIndex>();
// Lightweight metadata kept across cache evictions so unchanged or appended
// files keep their fileId and idle SSE reconciles do not re-parse evicted logs.
const rememberedFiles = new Map<string, RememberedFileState>();
const reads = new Map<string, Promise<ConversationIndex>>();
const MAX_CACHED_FILES = 16;
const MAX_CACHED_BYTES = 64 * 1024 * 1024;
const MAX_REMEMBERED_FILES = 512;

export function clearConversationIndexes(filePath?: string): void {
  if (filePath) {
    indexes.delete(filePath);
    rememberedFiles.delete(filePath);
  } else {
    indexes.clear();
    rememberedFiles.clear();
  }
}

function rememberFileState(filePath: string, index: ConversationIndex): void {
  rememberedFiles.delete(filePath);
  rememberedFiles.set(filePath, {
    identity: index.identity,
    fileId: index.fileId,
    offset: index.offset,
    size: index.size,
    mtimeMs: index.mtimeMs,
    anchor: index.anchor,
    inheritedFiles: index.inheritedFiles,
    version: index.parser.version,
    visibleCount: index.parser.visibleCount,
    messageCount: index.parser.messages.length,
    liveDiverged: index.liveDiverged,
    minSafeOffset: index.minSafeOffset,
  });
  while (rememberedFiles.size > MAX_REMEMBERED_FILES) {
    const oldest = rememberedFiles.keys().next().value;
    if (oldest === undefined) break;
    rememberedFiles.delete(oldest);
  }
}

type RolloutHandle = Awaited<ReturnType<typeof openRollout>>;
type RolloutStats = Awaited<ReturnType<RolloutHandle["stat"]>>;

async function isPrefixUnchanged(
  handle: RolloutHandle,
  stats: RolloutStats,
  state: Pick<
    ConversationIndex,
    "identity" | "offset" | "size" | "mtimeMs" | "anchor" | "inheritedFiles"
  >,
): Promise<boolean> {
  if (await inheritedHistoryChanged(state.inheritedFiles)) return false;
  const identity = `${stats.dev}:${stats.ino}:${stats.birthtimeMs}`;
  if (
    state.identity !== identity ||
    stats.size < state.size ||
    (stats.size === state.size && stats.mtimeMs !== state.mtimeMs)
  ) {
    return false;
  }
  if (state.anchor.length) {
    const anchor = Buffer.alloc(state.anchor.length);
    const result = await handle.read(
      anchor,
      0,
      anchor.length,
      state.offset - anchor.length,
    );
    if (result.bytesRead !== anchor.length || !anchor.equals(state.anchor))
      return false;
  }
  return true;
}

async function isRememberedFileUnchanged(
  filePath: string,
  remembered: RememberedFileState,
): Promise<boolean> {
  let handle: RolloutHandle;
  try {
    handle = await openRollout(filePath, "r");
  } catch {
    return false;
  }
  try {
    const stats = await handle.stat();
    if (stats.size !== remembered.size || stats.mtimeMs !== remembered.mtimeMs)
      return false;
    return await isPrefixUnchanged(handle, stats, remembered);
  } catch {
    return false;
  } finally {
    await handle.close();
  }
}

async function parseRange(
  handle: RolloutHandle,
  index: ConversationIndex,
  limit: number,
): Promise<void> {
  // Parse only appended bytes, with bounded reads and complete UTF-8 records.
  let position = index.offset;
  let remainder = Buffer.alloc(0);
  while (position < limit) {
    const buffer = Buffer.allocUnsafe(Math.min(1024 * 1024, limit - position));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
    if (!bytesRead) break;
    position += bytesRead;
    const data = remainder.length
      ? Buffer.concat([remainder, buffer.subarray(0, bytesRead)])
      : buffer.subarray(0, bytesRead);
    const newline = data.lastIndexOf(10);
    const end = position >= limit ? data.length : newline + 1;
    const parsed = parseConversationTextChunk(
      data.subarray(0, end).toString("utf8"),
      index.inheritedBytes + index.offset,
      undefined,
      index.parser,
    );
    index.offset += parsed.consumedBytes;
    remainder = data.subarray(parsed.consumedBytes);
  }
}

async function readIndex(
  filePath: string,
  resolveSessionFile?: SessionFileResolver,
): Promise<ConversationIndex> {
  const pending = reads.get(filePath);
  if (pending) return pending;
  const read = refreshIndex(filePath, resolveSessionFile);
  reads.set(filePath, read);
  try {
    return await read;
  } finally {
    if (reads.get(filePath) === read) reads.delete(filePath);
  }
}

async function refreshIndex(
  filePath: string,
  resolveSessionFile?: SessionFileResolver,
): Promise<ConversationIndex> {
  const handle = await openRollout(filePath, "r");
  try {
    const stats = await handle.stat();
    const identity = `${stats.dev}:${stats.ino}:${stats.birthtimeMs}`;
    let index = indexes.get(filePath);
    if (index && !(await isPrefixUnchanged(handle, stats, index)))
      index = undefined;
    if (!index) {
      const candidate = rememberedFiles.get(filePath);
      const remembered =
        candidate && (await isPrefixUnchanged(handle, stats, candidate))
          ? candidate
          : undefined;
      const parser = new ConversationParserState();
      const inherited = await readInheritedHistory(
        filePath,
        parser,
        resolveSessionFile,
      );
      index = {
        identity,
        fileId: `${identity}:${randomUUID()}`,
        offset: 0,
        size: 0,
        mtimeMs: 0,
        anchor: Buffer.alloc(0),
        parser,
        inheritedBytes: inherited.bytes,
        inheritedMessages: parser.messages.length,
        inheritedFiles: inherited.files,
        liveDiverged: false,
        minSafeOffset: 0,
      };
      if (remembered) {
        if (remembered.offset > 0) {
          await parseRange(handle, index, remembered.offset);
        }
        const continuous =
          index.offset === remembered.offset &&
          index.parser.messages.length === remembered.messageCount &&
          index.parser.visibleCount === remembered.visibleCount &&
          (remembered.liveDiverged
            ? index.parser.version <= remembered.version
            : index.parser.version === remembered.version);
        if (continuous) {
          index.fileId = remembered.fileId;
          if (remembered.liveDiverged) {
            index.parser.version = remembered.version;
            index.liveDiverged = true;
            index.minSafeOffset = Math.max(
              remembered.minSafeOffset,
              remembered.version,
            );
          } else {
            index.minSafeOffset = remembered.minSafeOffset;
          }
        }
      }
    }
    await parseRange(handle, index, stats.size);
    index.size = stats.size;
    index.mtimeMs = stats.mtimeMs;
    index.anchor = Buffer.alloc(Math.min(256, index.offset));
    if (index.anchor.length)
      await handle.read(
        index.anchor,
        0,
        index.anchor.length,
        index.offset - index.anchor.length,
      );
    rememberFileState(filePath, index);
    indexes.delete(filePath);
    indexes.set(filePath, index);
    let cachedBytes = [...indexes.values()].reduce(
      (sum, entry) => sum + entry.size + entry.inheritedBytes,
      0,
    );
    for (const [path, entry] of indexes) {
      if (indexes.size <= MAX_CACHED_FILES && cachedBytes <= MAX_CACHED_BYTES)
        break;
      if (
        path === filePath ||
        entry.parser.messages.some((message) => message.streaming)
      )
        continue;
      indexes.delete(path);
      cachedBytes -= entry.size + entry.inheritedBytes;
    }
    return index;
  } finally {
    await handle.close();
  }
}

interface ExternalMedia {
  sessionId: string;
  /** The message with its large inline media replaced by addresses. */
  message: ConversationMessage;
  /** Each replaced item's data URL, by its hash. */
  media: Map<string, string>;
}

// Per message version: the parser replaces a message object when it changes.
const externalMedia = new WeakMap<ConversationMessage, ExternalMedia>();

function mediaHash(dataUrl: string): string {
  return createHash("sha256").update(dataUrl).digest("hex").slice(0, 32);
}

/** The data URL a value holds when it goes by address, else null. */
function externalMediaOf(
  value: string,
  generatedResult: boolean,
): string | null {
  if (value.length < MIN_EXTERNAL_MEDIA_CHARS) return null;
  if (!generatedResult) return isExternalMediaDataUrl(value) ? value : null;
  // A generated image's result is a data URL or bare base64.
  const dataUrl = generatedImageDataUrl(value);
  return dataUrl && isExternalMediaDataUrl(dataUrl) ? dataUrl : null;
}

/**
 * A message with large inline images and audio replaced by their addresses
 * (`conversationMediaRef`), which the conversation view loads when shown.
 */
function externalizeMedia(
  message: ConversationMessage,
  sessionId: string,
): ExternalMedia {
  const cached = externalMedia.get(message);
  if (cached?.sessionId === sessionId) return cached;
  const media = new Map<string, string>();
  const sequence = message.sequence ?? 0;
  const visit = (value: unknown, key: string, parentKey: string): unknown => {
    if (typeof value === "string") {
      const dataUrl = externalMediaOf(
        value,
        key === "result" && parentKey === "generatedImage",
      );
      if (!dataUrl) return value;
      const hash = mediaHash(dataUrl);
      media.set(hash, dataUrl);
      return conversationMediaRef(sessionId, hash, sequence);
    }
    if (Array.isArray(value)) {
      let next: unknown[] | null = null;
      for (let i = 0; i < value.length; i++) {
        const item = visit(value[i], "", key);
        if (item !== value[i]) (next ??= value.slice())[i] = item;
      }
      return next ?? value;
    }
    if (value && typeof value === "object") {
      let next: Record<string, unknown> | null = null;
      for (const [name, item] of Object.entries(value)) {
        const result = visit(item, name, key);
        if (result !== item)
          (next ??= { ...(value as Record<string, unknown>) })[name] = result;
      }
      return next ?? value;
    }
    return value;
  };
  const entry: ExternalMedia = {
    sessionId,
    message: visit(message, "", "") as ConversationMessage,
    media,
  };
  externalMedia.set(message, entry);
  return entry;
}

function presentMessage(
  index: ConversationIndex,
  message: ConversationIndex["parser"]["messages"][number],
) {
  if ((message.sequence ?? 0) <= index.inheritedMessages) {
    return {
      ...message,
      editable: false,
      editId: undefined,
      editText: undefined,
    };
  }
  if (index.inheritedBytes && message.editId?.startsWith("offset:")) {
    return {
      ...message,
      editId: message.editId.replace(
        /^offset:(\d+):/,
        (_, offset) => `offset:${Number(offset) - index.inheritedBytes}:`,
      ),
    };
  }
  return message;
}

/**
 * How a reader presents messages: with `mediaSessionId`, large inline media
 * goes by address (the conversation view); without it, inline (exports,
 * plugins).
 */
function presenter(index: ConversationIndex, mediaSessionId?: string) {
  return (message: ConversationMessage) =>
    presentMessage(
      index,
      mediaSessionId
        ? externalizeMedia(message, mediaSessionId).message
        : message,
    );
}

export async function readConversationMessageWindow(
  filePath: string,
  beforeSequence?: number,
  resolveSessionFile?: SessionFileResolver,
  mediaSessionId?: string,
): Promise<ConversationMessageWindow> {
  const index = await readIndex(filePath, resolveSessionFile);
  const messages = index.parser.messages;
  const present = presenter(index, mediaSessionId);
  const end =
    beforeSequence === undefined
      ? messages.length
      : Math.max(0, Math.min(messages.length, Math.floor(beforeSequence) - 1));
  let start = 0;
  if (beforeSequence === undefined) {
    // Bootstrap the actual final page, including lifecycle records beside it.
    const firstNumber =
      Math.floor(Math.max(0, index.parser.visibleCount - 1) / 100) * 100 + 1;
    const first = messages.findIndex(
      (message) => (message.messageNumber ?? 0) >= firstNumber,
    );
    start = first >= 0 ? first : 0;
    while (start > 0 && messages[start - 1].messageNumber === undefined)
      start -= 1;
  } else {
    start = Math.max(0, end - 500);
  }
  const budget = beforeSequence === undefined ? 128 * 1024 : 512 * 1024;
  let bytes = 0;
  let boundedStart = end;
  // Sized as sent: media by address makes a window hold more messages.
  const presented: ConversationMessage[] = [];
  while (boundedStart > start) {
    const message = present(messages[boundedStart - 1]);
    const size = Buffer.byteLength(JSON.stringify(message));
    if (boundedStart < end && bytes + size > budget) break;
    bytes += size;
    presented.push(message);
    boundedStart -= 1;
  }
  start = boundedStart;
  return {
    messages: presented.reverse(),
    historyStartSequence: start === 0 ? 0 : start + 1,
    nextOffset: index.parser.version,
    done: true,
    fileId: index.fileId,
    totalMessages: index.parser.visibleCount,
  };
}

export async function readConversationMessageUpdates(
  filePath: string,
  fromOffset: number,
  maxPayloadBytes = 128 * 1024,
  resolveSessionFile?: SessionFileResolver,
  mediaSessionId?: string,
): Promise<StreamResult> {
  if (!indexes.has(filePath) && !reads.has(filePath)) {
    const remembered = rememberedFiles.get(filePath);
    if (remembered && fromOffset >= remembered.version) {
      const unchanged = await isRememberedFileUnchanged(filePath, remembered);
      if (
        unchanged &&
        !indexes.has(filePath) &&
        !reads.has(filePath) &&
        rememberedFiles.get(filePath) === remembered
      ) {
        rememberedFiles.delete(filePath);
        rememberedFiles.set(filePath, remembered);
        return {
          messages: [],
          nextOffset: remembered.version,
          done: true,
          fileId: remembered.fileId,
          totalMessages: remembered.visibleCount,
        };
      }
    }
  }
  const index = await readIndex(filePath, resolveSessionFile);
  if (fromOffset > 0 && fromOffset < index.minSafeOffset) {
    return {
      messages: [],
      nextOffset: 0,
      done: true,
      fileId: `${index.fileId}:stale`,
      totalMessages: index.parser.visibleCount,
    };
  }
  const present = presenter(index, mediaSessionId);
  const candidates = index.parser.messages.filter(
    (message) => message.revision! > fromOffset,
  );
  candidates.sort((a, b) => a.revision! - b.revision!);
  let bytes = 0;
  let end = 0;
  const presented: ConversationMessage[] = [];
  while (end < candidates.length) {
    const message = present(candidates[end]);
    const size = Buffer.byteLength(JSON.stringify(message));
    if (end > 0 && bytes + size > maxPayloadBytes) break;
    bytes += size;
    presented.push(message);
    end += 1;
  }
  const done = end === candidates.length;
  return {
    messages: presented,
    nextOffset: done ? index.parser.version : candidates[end - 1].revision!,
    done,
    fileId: index.fileId,
    totalMessages: index.parser.visibleCount,
  };
}

/** Events are ingested in app-server order, before they fan out to any browser. */
export async function applyConversationLiveEvent(
  filePath: string,
  event: CodexAppServerEvent,
  resolveSessionFile?: SessionFileResolver,
): Promise<void> {
  const index = await readIndex(filePath, resolveSessionFile);
  const state = index.parser;
  const versionBefore = state.version;
  switch (event.type) {
    case "assistant_delta":
    case "plan_delta":
      state.applyStreamText(
        event.turnId,
        event.itemId,
        "assistant",
        event.delta,
      );
      break;
    case "reasoning_summary_delta":
      state.applyStreamText(
        event.turnId,
        event.itemId,
        "reasoning",
        event.delta,
      );
      break;
    case "reasoning_text_delta":
      state.applyStreamText(
        event.turnId,
        event.itemId,
        "agent_reasoning",
        event.delta,
      );
      break;
    case "item_started":
      state.noteItemStart(event.turnId, event.itemId, event.metadata ?? {});
      break;
    case "item_completed":
      state.completeStreamItem(
        event.turnId,
        event.itemId,
        event.item,
        event.metadata,
      );
      break;
    case "image_generation_updated":
      state.applyStreamImage(
        event.turnId,
        event.itemId,
        event.item,
        false,
        event.metadata,
      );
      break;
    case "thread_status":
      if (
        event.turnId &&
        (event.status === "idle" || event.status === "systemError")
      )
        state.completeStreamTurn(event.turnId);
      break;
  }
  if (state.version !== versionBefore) {
    index.liveDiverged = true;
  }
  rememberFileState(filePath, index);
}

/**
 * The data URL behind a media address of a session's message (`sequence`
 * first, then the whole session in case messages moved), or null.
 */
export async function readConversationMedia(
  filePath: string,
  sessionId: string,
  sequence: number,
  hash: string,
  resolveSessionFile?: SessionFileResolver,
): Promise<string | null> {
  const index = await readIndex(filePath, resolveSessionFile);
  const messages = index.parser.messages;
  const candidate = messages[sequence - 1];
  const found =
    candidate && externalizeMedia(candidate, sessionId).media.get(hash);
  if (found) return found;
  for (let i = messages.length - 1; i >= 0; i--) {
    const other = externalizeMedia(messages[i], sessionId).media.get(hash);
    if (other) return other;
  }
  return null;
}

export async function readConversationMessageSnapshot(
  filePath: string,
  resolveSessionFile?: SessionFileResolver,
) {
  const index = await readIndex(filePath, resolveSessionFile);
  return index.parser.messages.map((message) => presentMessage(index, message));
}
