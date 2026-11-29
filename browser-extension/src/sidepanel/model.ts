import {
  splitPageContext,
  type ContentBlock,
  type ConversationMessage,
} from "./deck";

export type StepKind =
  | "read"
  | "look"
  | "open"
  | "click"
  | "type"
  | "key"
  | "scroll"
  | "tab"
  | "wait"
  | "app"
  | "command"
  | "search"
  | "edit"
  | "other";

export interface Step {
  id: string;
  kind: StepKind;
  label: string;
  status: "running" | "done" | "error";
}

export type Item =
  | { kind: "step"; step: Step }
  | { kind: "commentary"; id: string; text: string }
  | { kind: "answer"; id: string; text: string; streaming: boolean }
  | { kind: "error"; id: string; text: string }
  | { kind: "stopped"; id: string };

export interface Turn {
  id: string;
  user: { text: string; page: { title: string; url: string } | null } | null;
  items: Item[];
  complete: boolean;
}

function textOf(content: string | ContentBlock[] | undefined): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("\n");
}

/**
 * Codex puts "Wall time: … seconds" (and sometimes an exit code, or "Script
 * completed" for code-mode scripts) and "Output:" before a tool's own text.
 */
const CODEX_HEADER =
  /^(?:(?:Chunk ID|Exit code|Wall time|Process exited|Original token count|Script [a-z]+)[^\n]*\n)+Output:(?:\n|$)/;

function withoutCodexHeader(text: string): string {
  const header = CODEX_HEADER.exec(text);
  return header ? text.slice(header[0].length) : text;
}

/* ------------------------------------------------------------------ */
/* Code-mode scripts                                                   */
/* ------------------------------------------------------------------ */

// With code mode on, Codex calls tools from a script it runs with `exec`:
// `await tools.mcp__codex_deck_browser__browser_click({ref: "e4"})`. One
// script may type, choose and click; each of those becomes its own step.

const COMPUTER_TOOLS = new Set([
  "list_apps",
  "get_app_state",
  "click",
  "type_text",
  "press_key",
  "scroll",
  "drag",
  "set_value",
  "perform_action",
  "select_menu_item",
  "open_app",
]);

export interface ScriptCall {
  name: string;
  args: Record<string, unknown>;
}

const unquote = (text: string) => {
  try {
    return JSON.parse(`"${text}"`) as string;
  } catch {
    return text;
  }
};

/** The literal arguments of a call in a script: strings, numbers, a first array item. */
function scriptArgs(source: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const pattern =
    /([A-Za-z_]\w*)\s*:\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|\[\s*["']((?:[^"'\\]|\\.)*)["']|(-?\d+(?:\.\d+)?))/g;
  for (const match of source.matchAll(pattern)) {
    const [, key, double, single, first, number] = match;
    if (!key) continue;
    if (double !== undefined) out[key] = unquote(double);
    else if (single !== undefined) out[key] = single;
    else if (first !== undefined) out[key] = [unquote(first)];
    else if (number !== undefined) out[key] = Number(number);
  }
  return out;
}

/** The browser and computer-use calls in a code-mode script, in order. */
export function scriptCalls(input: unknown): ScriptCall[] {
  const a = args(input);
  const raw =
    typeof input === "string"
      ? input
      : [a.raw, a.code, a.input, a.script].find(
          (value): value is string => typeof value === "string",
        );
  if (!raw) return [];
  const calls: ScriptCall[] = [];
  const pattern =
    /\btools\.(?:mcp__([A-Za-z0-9-]+(?:_[A-Za-z0-9-]+)*?)__)?([A-Za-z_]\w*)\s*\(\s*(\{[^()]*\})?/g;
  for (const match of raw.matchAll(pattern)) {
    const [, server = "", name = "", body = ""] = match;
    const known =
      name.startsWith("browser_") ||
      (/computer_use/.test(server) && COMPUTER_TOOLS.has(name));
    if (known) calls.push({ name, args: scriptArgs(body) });
  }
  return calls;
}

/** What a code-mode script printed: each tool result's text, in order. */
function scriptOutputs(content: unknown): { text: string; isError: boolean }[] {
  const parts = Array.isArray(content)
    ? content
        .map((part) =>
          part && typeof part === "object"
            ? (part as { text?: unknown }).text
            : undefined,
        )
        .filter((text): text is string => typeof text === "string")
    : typeof content === "string"
      ? [content]
      : [];
  const outputs: { text: string; isError: boolean }[] = [];
  for (const part of parts) {
    const text = withoutCodexHeader(part).trim();
    if (!text) continue;
    try {
      const parsed = JSON.parse(text) as {
        content?: { text?: unknown }[];
        isError?: unknown;
      };
      if (parsed && Array.isArray(parsed.content)) {
        outputs.push({
          text: parsed.content
            .map((item) => (typeof item?.text === "string" ? item.text : ""))
            .join("\n"),
          isError: parsed.isError === true,
        });
        continue;
      }
    } catch {
      // plain text
    }
    outputs.push({ text, isError: false });
  }
  return outputs;
}

/** The verb a tool's result starts with, to match results to calls. */
const RESULT_VERB: Record<string, RegExp> = {
  browser_click: /^Clicked\b/,
  browser_type: /^Typed\b/,
  browser_select_option: /^Selected\b/,
  browser_hover: /^Hover/,
  click: /^Clicked\b/,
};

/** A tool result's text. Codex may send its header as a part of its own. */
function resultText(content: unknown): string {
  if (typeof content === "string") return withoutCodexHeader(content);
  if (!Array.isArray(content)) return "";
  const text = content
    .filter(
      (part): part is { text: string } =>
        !!part &&
        typeof part === "object" &&
        typeof (part as { text?: unknown }).text === "string",
    )
    .map((part) => part.text)
    .join("\n");
  return withoutCodexHeader(text);
}

function args(input: unknown): Record<string, any> {
  if (input && typeof input === "object" && !Array.isArray(input))
    return input as Record<string, any>;
  if (typeof input === "string") {
    try {
      const parsed = JSON.parse(input);
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
      // not JSON
    }
  }
  return {};
}

function host(url: unknown): string {
  try {
    return new URL(String(url)).host.replace(/^www\./, "");
  } catch {
    return String(url ?? "").slice(0, 60);
  }
}

const firstSentence = (text: string) => {
  const line = text.split("\n")[0]?.trim() ?? "";
  const cut = line.search(/\.\s|$/);
  const sentence = line
    .slice(0, cut >= 0 ? cut + 1 : undefined)
    .replace(/\.$/, "");
  return sentence.length > 90 ? `${sentence.slice(0, 89)}…` : sentence;
};

/** A short human description of a tool call, for the step list. */
export function describeTool(
  name: string,
  input: unknown,
  result: string,
): { kind: StepKind; label: string } {
  const a = args(input);
  const fromResult =
    result && !/^(error|failed)/i.test(result) ? firstSentence(result) : "";
  switch (name) {
    case "browser_snapshot":
      return { kind: "read", label: "Read the page" };
    case "browser_get_text":
      return { kind: "read", label: "Read the page text" };
    case "browser_screenshot":
      return { kind: "look", label: "Looked at the page" };
    case "browser_tabs":
      return { kind: "tab", label: "Checked open tabs" };
    case "browser_navigate":
      return { kind: "open", label: `Opened ${host(a.url)}` };
    case "browser_open_tab":
      return { kind: "open", label: `Opened ${host(a.url)} in a new tab` };
    case "browser_switch_tab":
      return { kind: "tab", label: "Switched tabs" };
    case "browser_close_tab":
      return { kind: "tab", label: "Closed a tab" };
    case "browser_history":
      return {
        kind: "open",
        label: a.direction === "forward" ? "Went forward" : "Went back",
      };
    case "browser_click":
      return { kind: "click", label: fromResult || "Clicked" };
    case "browser_type": {
      // "Typed 12 characters into textbox "Name"" → "Typed “Grace Hopper” into textbox "Name"".
      const typed =
        typeof a.text === "string" && a.text.length <= 40
          ? `Typed “${a.text}”`
          : "";
      const target = / into (.+)$/.exec(fromResult)?.[1];
      return {
        kind: "type",
        label:
          typed && target ? `${typed} into ${target}` : fromResult || "Typed",
      };
    }
    case "browser_press_key":
      return { kind: "key", label: `Pressed ${a.key ?? "a key"}` };
    case "browser_select_option":
      return { kind: "click", label: fromResult || "Chose an option" };
    case "browser_hover":
      return { kind: "click", label: fromResult || "Hovered" };
    case "browser_scroll":
      return { kind: "scroll", label: `Scrolled ${a.direction ?? ""}`.trim() };
    case "browser_wait":
      return { kind: "wait", label: "Waited for the page" };
    case "list_apps":
      return { kind: "app", label: "Checked open apps" };
    case "get_app_state":
      return { kind: "look", label: `Looked at ${a.app ?? "an app"}` };
    case "click":
      return {
        kind: "click",
        label: fromResult
          ? `${fromResult} in ${a.app ?? "the app"}`
          : `Clicked in ${a.app ?? "an app"}`,
      };
    case "type_text":
      return { kind: "type", label: `Typed in ${a.app ?? "an app"}` };
    case "press_key":
      return { kind: "key", label: `Pressed ${a.key ?? "a key"}` };
    case "scroll":
      return { kind: "scroll", label: `Scrolled ${a.app ?? ""}`.trim() };
    case "drag":
      return { kind: "click", label: `Dragged in ${a.app ?? "an app"}` };
    case "set_value":
      return { kind: "type", label: `Set a value in ${a.app ?? "an app"}` };
    case "select_menu_item":
      return {
        kind: "click",
        label: `Chose ${Array.isArray(a.path) ? a.path.join(" → ") : "a menu item"}`,
      };
    case "open_app":
      return { kind: "app", label: `Opened ${a.app ?? "an app"}` };
    case "web_search":
      return {
        kind: "search",
        label: a.query ? `Searched “${a.query}”` : "Searched the web",
      };
    case "apply_patch":
      return { kind: "edit", label: "Edited files" };
    case "exec": {
      // A code-mode script without browser or app actions.
      const script = String(a.raw ?? a.code ?? a.input ?? input ?? "");
      if (/\bALL_TOOLS\b/.test(script) && !/\btools\.\w/.test(script))
        return { kind: "search", label: "Looked up tools" };
      if (/\btools\.web__/.test(script))
        return { kind: "search", label: "Searched the web" };
      if (/\btools\.apply_patch\b/.test(script))
        return { kind: "edit", label: "Edited files" };
      return { kind: "command", label: "Ran a command" };
    }
    case "exec_command":
    case "shell":
    case "local_shell":
    case "shell_command":
      return { kind: "command", label: "Ran a command" };
  }
  return { kind: "other", label: name.replace(/_/g, " ") };
}

/** What a step says while it runs ("Clicking…"), before its result names the target. */
export function runningLabel(name: string, input: unknown): string {
  const a = args(input);
  switch (name) {
    case "browser_snapshot":
    case "browser_get_text":
      return "Reading the page…";
    case "browser_screenshot":
      return "Looking at the page…";
    case "browser_navigate":
    case "browser_open_tab":
      return `Opening ${host(a.url)}…`;
    case "browser_click":
    case "click":
      return "Clicking…";
    case "browser_type":
    case "type_text":
    case "set_value":
      return "Typing…";
    case "browser_press_key":
    case "press_key":
      return `Pressing ${a.key ?? "a key"}…`;
    case "browser_scroll":
    case "scroll":
      return "Scrolling…";
    case "browser_wait":
      return "Waiting for the page…";
    case "get_app_state":
      return `Looking at ${a.app ?? "the app"}…`;
    case "web_search":
      return "Searching the web…";
    case "exec":
    case "exec_command":
    case "shell":
    case "local_shell":
    case "shell_command":
      return "Running a command…";
  }
  return `${describeTool(name, input, "").label}…`;
}

/** A step and the call it shows. */
type MetaStep = Step & { name: string; input: unknown; script: boolean };

/** Labels each action of a finished script from what the script printed. */
function finishScript(group: MetaStep[], block: ContentBlock) {
  const outputs = scriptOutputs(block.content).map((output) => ({
    ...output,
    used: false,
  }));
  const header = Array.isArray(block.content)
    ? String((block.content[0] as { text?: unknown } | undefined)?.text ?? "")
    : String(block.content ?? "");
  const scriptFailed =
    block.is_error === true || /^Script failed/i.test(header);
  // Each action takes the first unused result that starts with its verb.
  const matches = new Map<MetaStep, string>();
  for (const step of group) {
    const verb = RESULT_VERB[step.name];
    const match = verb
      ? outputs.find(
          (output) =>
            !output.used && !output.isError && verb.test(output.text.trim()),
        )
      : undefined;
    if (!match) continue;
    match.used = true;
    matches.set(step, match.text.trim());
  }
  // A refusal belongs to an action still without a result (reads rarely fail).
  const failed = new Set<MetaStep>();
  for (const output of outputs.filter((item) => item.isError)) {
    const open = group.filter(
      (step) => !matches.has(step) && !failed.has(step),
    );
    const target = open.find((step) => RESULT_VERB[step.name]) ?? open.at(-1);
    if (target) failed.add(target);
  }
  for (const step of group) {
    const actionWithoutResult =
      scriptFailed && !matches.has(step) && !!RESULT_VERB[step.name];
    step.status = failed.has(step) || actionWithoutResult ? "error" : "done";
    step.label = describeTool(
      step.name,
      step.input,
      matches.get(step) ?? "",
    ).label;
  }
}

/** Groups conversation messages into turns for the chat view. */
export function buildTurns(
  messages: ConversationMessage[],
  generating: boolean,
): Turn[] {
  const turns: Turn[] = [];
  const byId = new Map<string, Turn>();
  const steps = new Map<string, MetaStep[]>();
  const turnOf = (message: ConversationMessage) => {
    const id = message.turnId ?? `turn-${turns.length}`;
    let turn = byId.get(id);
    if (!turn) {
      turn = { id, user: null, items: [], complete: false };
      byId.set(id, turn);
      turns.push(turn);
    }
    return turn;
  };

  for (const [index, message] of messages.entries()) {
    const key = `${message.sequence ?? index}`;
    if (message.type === "user") {
      const raw = textOf(message.message?.content);
      if (!raw.trim() || raw.startsWith("<environment_context>")) continue;
      const turn = turnOf(message);
      if (!turn.user) turn.user = splitPageContext(raw);
      continue;
    }
    if (message.type === "assistant") {
      const turn = turnOf(message);
      const content = message.message?.content;
      const blocks: ContentBlock[] =
        typeof content === "string"
          ? [{ type: "text", text: content }]
          : (content ?? []);
      for (const [offset, block] of blocks.entries()) {
        if (block.type === "text" && block.text?.trim()) {
          const text = block.text.trim();
          if (text.startsWith("::")) continue; // app directives, not prose
          if (message.message?.phase === "commentary")
            turn.items.push({
              kind: "commentary",
              id: `${key}:${offset}`,
              text,
            });
          else
            turn.items.push({
              kind: "answer",
              id: `${key}:${offset}`,
              text,
              streaming: message.streaming === true,
            });
        } else if (block.type === "tool_use" && block.name) {
          const id = block.id ?? `${key}:${offset}`;
          // A code-mode script shows the browser and app actions it runs.
          const inner = block.name === "exec" ? scriptCalls(block.input) : [];
          const calls = inner.length
            ? inner
            : [{ name: block.name, args: block.input as never }];
          const group: MetaStep[] = calls.map((call, position) => ({
            id: inner.length ? `${id}#${position}` : id,
            kind: describeTool(call.name, call.args, "").kind,
            label: runningLabel(call.name, call.args),
            status: "running",
            name: call.name,
            input: call.args,
            script: inner.length > 0,
          }));
          steps.set(id, group);
          for (const step of group) turn.items.push({ kind: "step", step });
        } else if (block.type === "tool_result") {
          const group = block.tool_use_id
            ? steps.get(block.tool_use_id)
            : undefined;
          if (group?.[0]?.script) finishScript(group, block);
          else if (group?.[0]) {
            const step = group[0];
            const raw = resultText(block.content);
            const failed =
              block.is_error === true || /^(error|failed)\b/i.test(raw.trim());
            step.status = failed ? "error" : "done";
            step.label = describeTool(
              step.name,
              step.input,
              failed ? "" : raw,
            ).label;
          }
        }
      }
      continue;
    }
    if (message.type === "system_error") {
      const turn = turnOf(message);
      const text =
        textOf(message.message?.content) ||
        message.summary ||
        "Codex reported an error.";
      turn.items.push({ kind: "error", id: key, text });
      continue;
    }
    if (message.type === "turn_aborted") {
      turnOf(message).items.push({ kind: "stopped", id: key });
      continue;
    }
    if (message.type === "task_complete") turnOf(message).complete = true;
  }

  // Steps still "running" in a finished turn did finish.
  for (const [index, turn] of turns.entries()) {
    const live = generating && index === turns.length - 1;
    if (live) continue;
    turn.complete = true;
    for (const item of turn.items)
      if (item.kind === "step" && item.step.status === "running") {
        const meta = item.step as Step & { name?: string; input?: unknown };
        item.step.status = "done";
        if (meta.name)
          item.step.label = describeTool(meta.name, meta.input, "").label;
      }
  }
  return turns.filter((turn) => turn.user || turn.items.length > 0);
}
