import { fromMarkdown } from "mdast-util-from-markdown";
import { parsePatchSummaryRows } from "../../web/patch-summary";
import {
  isAbsoluteFilePath,
  resolveMessageFileLinkTargetFromHref,
  resolveMessageImagePath,
} from "../../web/path-utils";
import { parseReviewReport, reviewLocationHref } from "../../web/review-report";
import { getAnswerRestriction } from "../conversation-item-metadata";
import {
  getCodexDir,
  getConversation,
  type ConversationMessage,
} from "../storage";
import { getWorkflowDetail } from "../workflows";
import { resolveExternalSessionConversation } from "./route-helpers";

function addLink(paths: Set<string>, href: string) {
  const target = resolveMessageFileLinkTargetFromHref(href);
  if (target && isAbsoluteFilePath(target.path)) paths.add(target.path);
}

function addImage(paths: Set<string>, src: string) {
  const path = resolveMessageImagePath(src);
  if (path) paths.add(path);
}

/** Match explicit links and previewable images, excluding unused definitions and code samples. */
function addMarkdownLinks(paths: Set<string>, text?: string | null) {
  if (!text || !/\]\(|\]:|<file:/i.test(text)) return;
  const nodes = [...fromMarkdown(text).children];
  const definitions = new Map<string, string>();
  const references = new Set<string>();
  const imageReferences = new Set<string>();
  // Walk backwards so the first definition of a repeated name wins.
  while (nodes.length) {
    const node = nodes.pop()!;
    if (node.type === "link") addLink(paths, node.url);
    if (node.type === "image") addImage(paths, node.url);
    if (node.type === "definition") definitions.set(node.identifier, node.url);
    if (node.type === "linkReference") references.add(node.identifier);
    if (node.type === "imageReference") imageReferences.add(node.identifier);
    if ("children" in node) {
      for (const child of node.children) nodes.push(child);
    }
  }
  for (const [id, url] of definitions) {
    if (references.has(id)) addLink(paths, url);
    else if (imageReferences.has(id)) addImage(paths, url);
  }
}

function addMessageText(paths: Set<string>, text: string) {
  const report = parseReviewReport(text);
  if (!report) return addMarkdownLinks(paths, text);
  addMarkdownLinks(paths, report.summary);
  for (const { location, body } of report.findings) {
    if (location) addLink(paths, reviewLocationHref(location));
    addMarkdownLinks(paths, body);
  }
}

// As with conversation media, each parser revision has a new object. Paging
// through a linked file should not reparse the transcript on every request.
const linksByMessage = new WeakMap<ConversationMessage, ReadonlySet<string>>();
const noLinks = new Set<string>();

function messageLinks(message: ConversationMessage): ReadonlySet<string> {
  const cached = linksByMessage.get(message);
  if (cached) return cached;
  if (getAnswerRestriction(message.moderation)) return noLinks;
  const paths = new Set<string>();
  const content = message.message?.content;
  if (typeof content === "string") {
    addMessageText(paths, content);
  } else if (!content) {
    addMarkdownLinks(paths, message.summary);
  } else {
    for (const block of content) {
      if (block.text) addMessageText(paths, block.text);
      if (block.thinking) addMarkdownLinks(paths, block.thinking);
      if (typeof block.content === "string")
        addMarkdownLinks(paths, block.content);
      if (block.type !== "tool_use" || block.name !== "apply_patch") continue;
      const input = block.input as Record<string, unknown> | undefined;
      const patch = input?.patch ?? input?.input ?? input?.raw;
      if (typeof patch !== "string") continue;
      for (const row of parsePatchSummaryRows(patch)) {
        addLink(paths, row.path);
        if (row.movePath) addLink(paths, row.movePath);
      }
    }
  }
  linksByMessage.set(message, paths.size ? paths : noLinks);
  return paths;
}

/** Validate against the current transcript, including live updates and ACP sessions. */
export async function sessionLinksToFile(
  sessionId: string,
  path: string,
): Promise<boolean> {
  const messages =
    (await resolveExternalSessionConversation(sessionId)) ??
    (await getConversation(sessionId));
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messageLinks(messages[index]).has(path)) return true;
  }
  return false;
}

export async function workflowLinksToFile(
  key: string,
  path: string,
): Promise<boolean> {
  const { scheduler, tasks, boundSessionId } = await getWorkflowDetail(
    key,
    getCodexDir(),
  );
  const paths = new Set<string>();
  addMarkdownLinks(paths, scheduler.lastReason);
  addMarkdownLinks(
    paths,
    scheduler.lastComposedPrompt || scheduler.builtInPrompt,
  );
  for (const task of tasks) {
    addMarkdownLinks(paths, task.summary);
    addMarkdownLinks(paths, task.failureReason);
  }
  if (paths.has(path)) return true;
  return boundSessionId ? sessionLinksToFile(boundSessionId, path) : false;
}
