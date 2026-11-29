import assert from "node:assert/strict";
import test from "node:test";
import type {
  ContentBlock,
  ConversationMessage,
} from "../../browser-extension/src/sidepanel/deck";
import {
  buildTurns,
  scriptCalls,
} from "../../browser-extension/src/sidepanel/model";
import {
  isEmbedMessage,
  splitPageContext,
  withPageContext,
} from "../../browser-extension/src/page-context";

// The side panel's step list, fed the shapes real Codex produces: MCP results
// behind a "Wall time … Output:" header, and code-mode `exec` scripts that run
// several browser actions at once.

let sequence = 0;
const turnId = "turn-1";
const user = (text: string): ConversationMessage => ({
  type: "user",
  turnId,
  sequence: ++sequence,
  message: { role: "user", content: [{ type: "text", text }] },
});
const assistant = (...content: ContentBlock[]): ConversationMessage => ({
  type: "assistant",
  turnId,
  sequence: ++sequence,
  message: { role: "assistant", content },
});
const use = (id: string, name: string, input: unknown): ContentBlock => ({
  type: "tool_use",
  id,
  name,
  input,
});
const result = (
  id: string,
  parts: string[],
  isError = false,
): ContentBlock => ({
  type: "tool_result",
  tool_use_id: id,
  content: parts.map((text) => ({ type: "input_text", text })),
  is_error: isError,
});
const mcp = (text: string, isError = false) =>
  JSON.stringify({
    content: [{ type: "text", text }],
    ...(isError ? { isError } : {}),
  });

function steps(messages: ConversationMessage[], generating = false) {
  const [turn] = buildTurns(messages, generating);
  return (turn?.items ?? []).flatMap((item) =>
    item.kind === "step" ? [`${item.step.status} ${item.step.label}`] : [],
  );
}

test("labels direct MCP calls from their result, past Codex's timing header", () => {
  assert.deepEqual(
    steps([
      user("Sign me up"),
      assistant(use("c1", "browser_click", { ref: "e4" })),
      assistant(
        result("c1", [
          "Wall time: 0.6404 seconds\nOutput:",
          'Clicked button "Create account". Tab 1: "Join"',
        ]),
      ),
      assistant(use("c2", "browser_type", { ref: "e1", text: "Ada" })),
      assistant(
        result("c2", [
          'Wall time: 0.29 seconds\nOutput:\nTyped 3 characters into textbox "Your name".',
        ]),
      ),
    ]),
    [
      'done Clicked button "Create account"',
      'done Typed “Ada” into textbox "Your name"',
    ],
  );
});

test("splits a code-mode script into the browser actions it runs", () => {
  const raw = `const tab_id=724835224;
const steps=[
()=>tools.mcp__codex_deck_browser__browser_type({tab_id,ref:"e1",text:"Grace Hopper",clear:true}),
()=>tools.mcp__codex_deck_browser__browser_select_option({tab_id,ref:"e2",values:["Pro"]}),
()=>tools.mcp__codex_deck_browser__browser_click({tab_id,ref:"e3"})
]; for (const step of steps) {const r=await step();text(r);}`;
  assert.deepEqual(
    scriptCalls({ raw }).map((call) => call.name),
    ["browser_type", "browser_select_option", "browser_click"],
  );
  assert.deepEqual(scriptCalls({ raw })[0]?.args, {
    ref: "e1",
    text: "Grace Hopper",
  });

  const messages = [
    user("Fill in this form"),
    assistant(
      use("x1", "exec", {
        raw: 'text(ALL_TOOLS.filter(x=>x.name.startsWith("mcp__codex_deck_browser")));\n',
      }),
    ),
    assistant(
      result("x1", [
        "Script completed\nWall time 0.1 seconds\nOutput:\n",
        "[]",
      ]),
    ),
    assistant(use("x2", "exec", { raw })),
  ];
  // While the script runs, each action says what it is doing.
  assert.deepEqual(steps(messages, true), [
    "done Looked up tools",
    "running Typing…",
    "running Chose an option…",
    "running Clicking…",
  ]);

  messages.push(
    assistant(
      result("x2", [
        "Script completed\nWall time 1.2 seconds\nOutput:\n",
        mcp('Typed 12 characters into textbox "Your name".'),
        mcp('Selected Pro in combobox "Plan".'),
        mcp('Clicked checkbox "I agree to the terms". Tab 7: "Join"'),
      ]),
    ),
  );
  assert.deepEqual(steps(messages), [
    "done Looked up tools",
    'done Typed “Grace Hopper” into textbox "Your name"',
    'done Selected Pro in combobox "Plan"',
    'done Clicked checkbox "I agree to the terms"',
  ]);
});

test("marks the script action the extension refused as failed", () => {
  const raw = `await tools.mcp__codex_deck_browser__browser_snapshot({});
const r = await tools.mcp__codex_deck_browser__browser_click({ref:"e9"}); text(r);`;
  assert.deepEqual(
    steps([
      user("Click it"),
      assistant(use("x1", "exec", { raw })),
      assistant(
        result("x1", [
          "Script completed\nWall time 0.2 seconds\nOutput:\n",
          mcp("Stopped: the user pressed Stop in the browser.", true),
        ]),
      ),
    ]),
    ["done Read the page", "error Clicked"],
  );
});

test("leaves scripts without browser or app tools as one step", () => {
  assert.deepEqual(
    steps([
      user("Run tests"),
      assistant(
        use("x1", "exec", {
          raw: 'text(await tools.exec_command({cmd:"pnpm test"}));',
        }),
      ),
      assistant(
        result("x1", [
          "Script completed\nWall time 3 seconds\nOutput:\n",
          "ok",
        ]),
      ),
      // A `click` from some other server is not ours to describe.
      assistant(
        use("x2", "exec", { raw: "await tools.mcp__figma__click({x:1});" }),
      ),
      assistant(
        result("x2", ["Script completed\nWall time 0.1 seconds\nOutput:\n"]),
      ),
    ]),
    ["done Ran a command", "done Ran a command"],
  );
});

test("page context survives the trip to Codex and back, and embed messages are checked", () => {
  const page = {
    tabId: 12,
    title: 'Docs "v2" — Guide',
    url: "https://example.com/docs?a=1",
  };
  const sent = withPageContext("Summarize this", page);
  assert.match(sent, /tab_id 12/);
  assert.deepEqual(splitPageContext(sent), {
    text: "Summarize this",
    page: { title: page.title, url: page.url },
  });
  // Without a page the text goes as typed.
  assert.equal(withPageContext("Hi", null), "Hi");
  assert.deepEqual(splitPageContext("Hi"), { text: "Hi", page: null });

  assert.equal(isEmbedMessage({ type: "codex-deck:page", page: null }), true);
  assert.equal(isEmbedMessage({ type: "codex-deck:sending", tabId: 3 }), true);
  assert.equal(isEmbedMessage({ type: "something-else" }), false);
  assert.equal(isEmbedMessage("codex-deck:page"), false);
});
