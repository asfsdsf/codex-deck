import assert from "node:assert/strict";
import test from "node:test";
import { Puzzle, Redo2 } from "lucide-react";
import {
  parseDeckPluginManifest,
  type DeckPluginContributionsSnapshot,
} from "../../api/deck-plugin-manifest";
import { buildDeckPluginSessionRowExtensions } from "../../web/components/deck-plugin-contributions";

const manifest = (sessionToggle: unknown) => ({
  schemaVersion: 1,
  id: "toggle-plugin",
  name: "Toggle plugin",
  version: "1.0.0",
  description: "Adds a session toggle.",
  capabilities: [],
  entrypoints: {},
  contributions: {
    views: [
      {
        id: "panel",
        title: "Panel",
        slot: "session.footer",
        entrypoint: "panel.html",
      },
    ],
    sessionToggle,
  },
});

test("session toggles accept an optional row icon and indicator", () => {
  const parsed = parseDeckPluginManifest(
    manifest({ label: "Auto recovery", icon: "redo", indicator: "leading" }),
  );
  assert.deepEqual(parsed.contributions?.sessionToggle, {
    label: "Auto recovery",
    icon: "redo",
    indicator: "leading",
  });
  assert.deepEqual(
    parseDeckPluginManifest(manifest({ label: "Plain" })).contributions
      ?.sessionToggle,
    { label: "Plain" },
  );
  for (const invalid of [
    { label: "Bad icon", icon: "Redo" },
    { label: "Bad icon", icon: 3 },
    { label: "Bad indicator", indicator: "below" },
  ])
    assert.throws(() => parseDeckPluginManifest(manifest(invalid)));
});

test("plugin session toggles become row extensions", async () => {
  const toggles: Array<[string, string, boolean]> = [];
  const plugins: DeckPluginContributionsSnapshot["plugins"] = [
    {
      id: "auto-recovery",
      name: "Auto recovery",
      contributions: {
        sessionToggle: { label: "Auto recovery", icon: "redo" },
      },
      sessions: { "thread-1": true },
      statuses: {
        "thread-1": {
          phase: "waiting_retry",
          reason: "Retrying in 30s",
          updatedAt: 1,
        },
      },
    },
    {
      id: "plain",
      name: "Plain",
      contributions: {
        sessionToggle: { label: "Plain", indicator: "none" },
      },
      sessions: {},
      statuses: {},
    },
    {
      id: "no-toggle",
      name: "No toggle",
      contributions: {},
      sessions: {},
      statuses: {},
    },
  ];
  const extensions = buildDeckPluginSessionRowExtensions(
    plugins,
    "thread-1",
    async (pluginId, threadId, enabled) => {
      toggles.push([pluginId, threadId, enabled]);
    },
  );
  assert.deepEqual(
    extensions.map(({ id, label, icon, indicator, active, detail }) => ({
      id,
      label,
      icon,
      indicator,
      active,
      detail,
    })),
    [
      {
        id: "auto-recovery",
        label: "Auto recovery",
        icon: Redo2,
        indicator: "trailing",
        active: true,
        detail: "waiting retry: Retrying in 30s",
      },
      {
        id: "plain",
        label: "Plain",
        icon: Puzzle,
        indicator: "none",
        active: false,
        detail: undefined,
      },
    ],
  );
  await extensions[0].onToggle?.();
  await extensions[1].onToggle?.();
  assert.deepEqual(toggles, [
    ["auto-recovery", "thread-1", false],
    ["plain", "thread-1", true],
  ]);
});
