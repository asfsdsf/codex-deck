import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { AgentDescriptor } from "../../builtin-plugins/agents/types";
import { officeAgentHomes } from "../../builtin-plugins/spritecubby/agent-homes";

function folders() {
  const root = mkdtempSync(join(tmpdir(), "spritecubby-agent-homes-"));
  const dsh = join(root, "dsh");
  const other = join(root, "other");
  const claude = join(root, "claude");
  mkdirSync(dsh);
  mkdirSync(other);
  mkdirSync(claude);
  const dshLink = join(root, "dsh-link");
  symlinkSync(dsh, dshLink, "junction");
  return {
    dsh,
    other,
    claude,
    dshLink,
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** An agent home as the Agents built-in describes it. */
function home(
  id: string,
  type: string,
  patch: Partial<AgentDescriptor> = {},
): AgentDescriptor {
  return {
    id,
    label: id,
    type,
    typeName: type,
    custom: type === "custom",
    command: type,
    args: [],
    env: {},
    homeEnv: null,
    homePath: null,
    defaultHome: null,
    install: null,
    resolvedCommand: `/bin/${type}`,
    available: true,
    unavailableReason: null,
    ...patch,
  };
}

test("an office provider opens in the agent home of its type on the folder the office uses", () => {
  const paths = folders();
  try {
    const env = { DSH_HOME: paths.dsh };
    const homes = officeAgentHomes(
      [
        home("elsewhere", "dsh", {
          homeEnv: "DSH_HOME",
          homePath: paths.other,
          defaultHome: paths.dsh,
        }),
        // The office's DSH_HOME, through a symlink.
        home("mine", "dsh", {
          label: "DeepSeek",
          homeEnv: "DSH_HOME",
          homePath: paths.dshLink,
          defaultHome: paths.dsh,
        }),
      ],
      env,
    );
    assert.deepEqual(homes.get("dsh"), {
      homeId: "agent:mine",
      agentId: "mine",
      label: "DeepSeek",
    });
    assert.equal(homes.has("claude"), false, "no Claude Code home");
  } finally {
    paths.remove();
  }
});

test("a home left on the default folder matches an office on the default folder", () => {
  const paths = folders();
  try {
    // Codex Deck and the office share the environment the default comes from.
    const homes = officeAgentHomes(
      [
        home("agy", "agy", {
          homeEnv: "GEMINI_HOME",
          defaultHome: paths.other,
        }),
        home("ds", "dsh", { homeEnv: "DSH_HOME", defaultHome: paths.dsh }),
      ],
      { GEMINI_HOME: paths.other, DSH_HOME: paths.dsh },
    );
    assert.equal(homes.get("antigravity")?.homeId, "agent:agy");
    assert.equal(homes.get("dsh")?.homeId, "agent:ds");
  } finally {
    paths.remove();
  }
});

test("a home on another folder, or one that cannot run, keeps nothing of the office's", () => {
  const paths = folders();
  try {
    const homes = officeAgentHomes(
      [
        home("away", "dsh", {
          homeEnv: "DSH_HOME",
          homePath: paths.other,
          defaultHome: paths.dsh,
        }),
        home("missing", "kimi", {
          homeEnv: "KIMI_CODE_HOME",
          defaultHome: paths.other,
          available: false,
          resolvedCommand: null,
        }),
      ],
      { DSH_HOME: paths.dsh, KIMI_CODE_HOME: paths.other },
    );
    assert.equal(homes.size, 0);
  } finally {
    paths.remove();
  }
});

test("a custom home matches through the same home variable on the same folder, after a home of the type", () => {
  const paths = folders();
  try {
    const env = { CLAUDE_CONFIG_DIR: paths.claude };
    const custom = home("reclaude", "custom", {
      homeEnv: "CLAUDE_CONFIG_DIR",
      homePath: paths.claude,
    });
    assert.equal(
      officeAgentHomes([custom], env).get("claude")?.homeId,
      "agent:reclaude",
    );
    assert.equal(
      officeAgentHomes(
        [
          custom,
          home("claude", "claude", {
            homeEnv: "CLAUDE_CONFIG_DIR",
            defaultHome: paths.claude,
          }),
        ],
        env,
      ).get("claude")?.homeId,
      "agent:claude",
      "the home of the provider's own type comes first",
    );
    assert.equal(
      officeAgentHomes(
        [home("other", "custom", { homeEnv: "CLAUDE_CONFIG_DIR" })],
        env,
      ).size,
      0,
      "a custom home whose folder is unknown",
    );
  } finally {
    paths.remove();
  }
});

test("an agent type without a home folder matches its one store", () => {
  const homes = officeAgentHomes([home("oc", "opencode")], {});
  assert.equal(homes.get("opencode")?.homeId, "agent:oc");
});
