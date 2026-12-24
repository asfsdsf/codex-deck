import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  ClientModule,
  PluginHomeKind,
  PluginSnapshot,
} from "../../plugin-sdk";
import type { UiPatch } from "../../api/plugins/composition";
import { MarkdownRenderer } from "../../web/components/markdown-renderer";
import { matchRendererEntries } from "../../web/plugin-host/contributions";
import {
  PluginRegistryProvider,
  filterEntriesForHomeKind,
} from "../../web/plugin-host/react";
import { PluginClientRegistry } from "../../web/plugin-host/registry";
import { DeckRenderer } from "../../web/plugin-host/renderer";
import { DeckSlot } from "../../web/plugin-host/slot";
import { builtinSnapshot, fakePluginApi } from "../helpers/builtin-clients";
import { testPluginUuid } from "./test-utils";

const Piece = () => null;

function packageOf(
  id: string,
  options: {
    homes?: PluginHomeKind[];
    disabledHomes?: Array<"agent" | "chat">;
  } = {},
): PluginSnapshot {
  return {
    ...builtinSnapshot("codex-deck.files"),
    info: {
      id,
      uuid: testPluginUuid(id),
      name: id,
      version: "1.0.0",
      description: "",
      source: "package",
      scope: "home",
      hash: "h1",
      ...(options.homes ? { homes: options.homes } : {}),
    } as PluginSnapshot["info"],
    hasClient: true,
    clientRev: `${id}-1`,
    homes: options.homes ?? ["codex", "agent", "chat"],
    disabledHomes: options.disabledHomes ?? [],
  };
}

function registryOf(
  t: test.TestContext,
  modules: Record<string, ClientModule>,
) {
  const registry = new PluginClientRegistry({
    homeId: "main",
    api: fakePluginApi(),
    stateStorage: null,
    stateEvents: null,
  });
  const loader = (registry as unknown as { loader: { loadClient: unknown } })
    .loader;
  loader.loadClient = async (plugin: PluginSnapshot) => modules[plugin.info.id];
  t.after(() => registry.dispose());
  const builtins = Object.fromEntries(
    Object.keys(modules).map((id) => [
      id,
      async () => ({ default: modules[id] }),
    ]),
  );
  return {
    registry,
    apply: (
      plugins: PluginSnapshot[],
      ui: Record<string, UiPatch> = {},
    ): Promise<void> =>
      registry.reconcile(
        { plugins, composition: { ui, problems: [], safeMode: false } },
        builtins,
      ),
  };
}

test("matchRendererEntries ranks exact > longer prefix > shorter prefix > wildcard, then priority and package-over-builtin", async (t) => {
  const { registry, apply } = registryOf(t, {
    "codex-deck.files": {
      apply(ctx) {
        ctx.renderers.register("tool-use", {
          id: "builtin-exact",
          match: "mcp__github__list",
          priority: 10,
          component: Piece,
        });
      },
    },
    "pkg-a": {
      apply(ctx) {
        ctx.renderers.register("tool-use", {
          id: "wild",
          match: "*",
          priority: 999,
          component: Piece,
        });
        ctx.renderers.register("tool-use", {
          id: "short-prefix",
          match: "mcp__*",
          priority: 50,
          component: Piece,
        });
        ctx.renderers.register("tool-use", {
          id: "long-prefix",
          match: "mcp__github__*",
          priority: 1,
          component: Piece,
        });
        ctx.renderers.register("tool-use", {
          id: "pkg-exact",
          match: ["MCP__GITHUB__LIST", "bash"],
          priority: 10,
          component: Piece,
        });
      },
    },
  });

  await apply([builtinSnapshot("codex-deck.files"), packageOf("pkg-a")]);
  const all = registry.stores.renderer("tool-use").getSnapshot();

  assert.deepEqual(
    matchRendererEntries(all, "mcp__github__list").map((e) => e.id),
    ["pkg-exact", "builtin-exact", "long-prefix", "short-prefix", "wild"],
  );
  assert.deepEqual(
    matchRendererEntries(all, "mcp__github__get").map((e) => e.id),
    ["long-prefix", "short-prefix", "wild"],
  );
  assert.deepEqual(
    matchRendererEntries(all, "mcp__slack__post").map((e) => e.id),
    ["short-prefix", "wild"],
  );
  assert.deepEqual(
    matchRendererEntries(all, "BASH").map((e) => e.id),
    ["pkg-exact", "wild"],
  );
  assert.deepEqual(
    matchRendererEntries(all, "read").map((e) => e.id),
    ["wild"],
  );
});

test("plugins.patch.jsonc patches renderers, menus, and fine-grained slots, and unloading cleans up", async (t) => {
  const { registry, apply } = registryOf(t, {
    "pkg-ui": {
      apply(ctx) {
        ctx.renderers.register("markdown-fence", {
          id: "mermaid",
          match: "mermaid",
          priority: 1,
          component: Piece,
        });
        ctx.renderers.register("markdown-fence", {
          id: "mermaid-alt",
          match: "mermaid",
          priority: 5,
          component: Piece,
        });
        ctx.menus.register("session-row", {
          id: "export",
          label: "Export PDF",
          order: 20,
          run() {},
        });
        ctx.menus.register("session-row", {
          id: "tag",
          label: "Tag session",
          order: 10,
          run() {},
        });
        ctx.slots.register("message.actions", {
          id: "bookmark",
          order: 5,
          component: Piece,
        });
        ctx.slots.register("composer.dock", {
          id: "preset",
          order: 1,
          component: Piece,
        });
      },
    },
  });

  const plugins = [packageOf("pkg-ui")];
  await apply(plugins);

  assert.deepEqual(
    registry.stores
      .renderer("markdown-fence")
      .getSnapshot()
      .map((e) => e.id),
    ["mermaid-alt", "mermaid"],
  );
  assert.deepEqual(
    registry.stores
      .menu("session-row")
      .getSnapshot()
      .map((e) => [e.id, e.label]),
    [
      ["tag", "Tag session"],
      ["export", "Export PDF"],
    ],
  );
  assert.equal(registry.stores.slot("message.actions").getSnapshot().length, 1);
  assert.equal(registry.stores.slot("composer.dock").getSnapshot().length, 1);

  // Patch priority, label, order, and hidden
  await apply(plugins, {
    "renderer.markdown-fence:pkg-ui/mermaid": { priority: 50 },
    "renderer.markdown-fence:pkg-ui/mermaid-alt": { hidden: true },
    "menu.session-row:pkg-ui/export": { order: -5, title: "Save PDF" },
    "menu.session-row:pkg-ui/tag": { hidden: true },
    "slot.message.actions:pkg-ui/bookmark": { hidden: true },
  });

  assert.deepEqual(
    registry.stores
      .renderer("markdown-fence")
      .getSnapshot()
      .map((e) => e.id),
    ["mermaid"],
  );
  assert.deepEqual(
    registry.stores
      .menu("session-row")
      .getSnapshot()
      .map((e) => [e.id, e.label]),
    [["export", "Save PDF"]],
  );
  assert.equal(registry.stores.slot("message.actions").getSnapshot().length, 0);
  assert.equal(registry.stores.slot("composer.dock").getSnapshot().length, 1);

  // Unloading plugin removes every contribution
  await apply([]);
  assert.equal(
    registry.stores.renderer("markdown-fence").getSnapshot().length,
    0,
  );
  assert.equal(registry.stores.menu("session-row").getSnapshot().length, 0);
  assert.equal(registry.stores.slot("composer.dock").getSnapshot().length, 0);
});

test("ctx.renderers and ctx.menus validate inputs and isolate callback failures into toasts", async (t) => {
  const ran: string[] = [];
  const { registry, apply } = registryOf(t, {
    "pkg-valid": {
      apply(ctx) {
        assert.throws(
          () =>
            ctx.renderers.register("tool-use", {
              id: "bad-mid-star",
              match: "mcp*tool",
              component: Piece,
            }),
          /trailing wildcard/,
        );
        assert.throws(
          () =>
            ctx.renderers.register("tool-use", {
              id: "empty-match",
              match: [],
              component: Piece,
            }),
          /non-empty/,
        );
        assert.throws(
          () =>
            ctx.menus.register("session-row", {
              id: "no-run",
              label: "Broken",
              run: null as unknown as () => void,
            }),
          /function/,
        );

        ctx.menus.register("session-row", {
          id: "safe-ok",
          label: "Mark favorite",
          icon: "star",
          checked: (target) => target.pinned,
          when: (target) => target.sessionId === "s1",
          run(target) {
            ran.push(target.sessionId);
          },
        });
        ctx.menus.register("session-row", {
          id: "throws-when",
          label: "Bad predicate",
          when() {
            throw new Error("boom when");
          },
          run() {},
        });
        ctx.menus.register("session-row", {
          id: "throws-run",
          label: "Bad run",
          danger: true,
          async run() {
            throw new Error("boom run");
          },
        });
      },
    },
  });

  await apply([packageOf("pkg-valid")]);
  const items = registry.stores.menu("session-row").getSnapshot();
  assert.equal(items.length, 3);

  const sampleTarget = {
    origin: { kind: "codex" as const, homeId: "main" },
    sessionId: "s1",
    title: "Session 1",
    cwd: "/tmp",
    pinned: true,
    selected: false,
    state: "idle" as const,
  };

  const safeOk = items.find((i) => i.id === "safe-ok")!;
  assert.equal(safeOk.when?.(sampleTarget), true);
  assert.equal(safeOk.when?.({ ...sampleTarget, sessionId: "s2" }), false);
  assert.equal(
    typeof safeOk.checked === "function" && safeOk.checked(sampleTarget),
    true,
  );
  await safeOk.run(sampleTarget);
  assert.deepEqual(ran, ["s1"]);

  // Throwing when() returns false and logs a toast instead of throwing
  const badWhen = items.find((i) => i.id === "throws-when")!;
  assert.equal(badWhen.when?.(sampleTarget), false);
  assert.ok(
    registry.toasts
      .getSnapshot()
      .some((toast) => toast.message.includes("boom when")),
  );

  // Throwing run() resolves cleanly and pushes an error toast
  const badRun = items.find((i) => i.id === "throws-run")!;
  assert.equal(badRun.danger, true);
  await badRun.run(sampleTarget);
  assert.ok(
    registry.toasts
      .getSnapshot()
      .some((toast) => toast.message.includes("boom run")),
  );
});

test("DeckRenderer, DeckSlot, and MarkdownRenderer respect keyed matching and homeKind gating", async (t) => {
  const { registry, apply } = registryOf(t, {
    "codex-only": {
      apply(ctx) {
        ctx.renderers.register("markdown-fence", {
          id: "mermaid-box",
          match: "mermaid",
          component: ({ code, matchKey }) =>
            React.createElement(
              "figure",
              { "data-custom-fence": matchKey },
              `MERMAID:${code.trim()}`,
            ),
        });
        ctx.slots.register("message.actions", {
          id: "codex-btn",
          order: 1,
          component: ({ messageId }) =>
            React.createElement(
              "button",
              { "data-msg-action": messageId },
              "Pin",
            ),
        });
      },
    },
    "all-homes": {
      apply(ctx) {
        ctx.slots.register("composer.dock", {
          id: "dock-pill",
          order: 1,
          component: ({ draft }) =>
            React.createElement("div", { "data-dock": "yes" }, `D:${draft}`),
        });
      },
    },
  });

  await apply([
    packageOf("codex-only", { homes: ["codex"] }),
    packageOf("all-homes", { homes: ["codex", "agent", "chat"] }),
  ]);

  // Verify filterEntriesForHomeKind directly
  const clients = registry.plugins.getSnapshot();
  const fenceEntries = registry.stores.renderer("markdown-fence").getSnapshot();
  assert.equal(
    filterEntriesForHomeKind(fenceEntries, clients, "codex").length,
    1,
  );
  assert.equal(
    filterEntriesForHomeKind(fenceEntries, clients, "chat").length,
    0,
  );

  // In Codex home: mermaid fence uses custom renderer; ts fence uses shipped default
  registry.setContext({ homeKind: "codex" });
  const mdCodex = renderToStaticMarkup(
    React.createElement(
      PluginRegistryProvider,
      { registry },
      React.createElement(MarkdownRenderer, {
        content: "```mermaid\ngraph TD\n```\n\n```ts\nconst x = 1;\n```",
      }),
    ),
  );
  assert.match(mdCodex, /data-custom-fence="mermaid"/);
  assert.match(mdCodex, /MERMAID:graph TD/);
  assert.match(mdCodex, /const x = 1;/);

  // In Chat home: codex-only mermaid renderer is gated out, falling back to default
  registry.setContext({ homeKind: "chat" });
  const mdChat = renderToStaticMarkup(
    React.createElement(
      PluginRegistryProvider,
      { registry },
      React.createElement(MarkdownRenderer, {
        content: "```mermaid\ngraph TD\n```",
      }),
    ),
  );
  assert.doesNotMatch(mdChat, /data-custom-fence/);
  assert.match(mdChat, /graph TD/);

  // DeckSlot inherits context automatically and filters by homeKind
  const chatSlots = renderToStaticMarkup(
    React.createElement(
      PluginRegistryProvider,
      { registry },
      React.createElement(
        React.Fragment,
        null,
        React.createElement(DeckSlot, {
          name: "message.actions",
          props: { messageId: "m1" },
          fallback: React.createElement("span", null, "NO-MSG-ACTION"),
        }),
        React.createElement(DeckSlot, {
          name: "composer.dock",
          props: { draft: "hello" },
        }),
      ),
    ),
  );
  assert.match(chatSlots, /NO-MSG-ACTION/);
  assert.match(chatSlots, /D:hello/);

  // DeckRenderer fast path renders default directly when no renderer matches
  const fastPath = renderToStaticMarkup(
    React.createElement(
      PluginRegistryProvider,
      { registry },
      React.createElement(DeckRenderer, {
        kind: "tool-use",
        matchKey: "bash",
        props: {
          toolName: "bash",
          rawToolName: "bash",
          input: {},
          block: { type: "tool_use", name: "bash" },
          expanded: false,
          viewMode: "formatted",
        },
        renderDefault: () => React.createElement("span", null, "DEFAULT-BASH"),
      }),
    ),
  );
  assert.equal(fastPath, "<span>DEFAULT-BASH</span>");
});
