import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  sep,
} from "node:path";
import { absolute, exists, problem, readFileAt } from "./files.mjs";
import { record } from "./formats.mjs";

export function nativeHome(home, config) {
  if (home.type !== "custom" || Object.hasOwn(config.custom, home.id))
    return home;
  const adapters = {
    CLAUDE_CONFIG_DIR: "claude",
    GEMINI_CLI_HOME: "gemini",
    GEMINI_HOME: "agy",
    KIMI_CODE_HOME: "kimi",
    DSH_HOME: "dsh",
    QWEN_HOME: "qwen",
    COPILOT_HOME: "copilot",
    CURSOR_CONFIG_DIR: "cursor",
    KIRO_HOME: "kiro",
    VIBE_HOME: "vibe",
    HERMES_HOME: "hermes",
    QODER_CONFIG_DIR: "qoder",
    CODEBUDDY_CONFIG_DIR: "codebuddy",
  };
  return Object.hasOwn(adapters, home.homeEnv)
    ? { ...home, type: adapters[home.homeEnv] }
    : home;
}

// Extra adapters are opt-in for custom commands. Neither the file name nor
// field paths ever come from the browser's read/write requests.
export function parseConfig(input = {}) {
  if (
    !record(input) ||
    (Object.hasOwn(input, "custom") && !record(input.custom))
  )
    throw problem("Use an object keyed by agent home ID for custom mappings.");
  const custom = {};
  for (const [id, entry] of Object.entries(input.custom ?? {})) {
    if (
      !/^[A-Za-z0-9_-]{1,40}$/.test(id) ||
      !record(entry) ||
      typeof entry.file !== "string" ||
      !/^(?:config|settings|[a-zA-Z0-9_-]+[.-](?:config|settings))\.(?:jsonc?|toml|ya?ml)$/.test(
        entry.file,
      ) ||
      typeof entry.homeEnv !== "string" ||
      !/^[A-Za-z_][A-Za-z0-9_]*$/.test(entry.homeEnv)
    )
      throw problem(
        "Custom entries need an agent ID, a homeEnv and a config or settings filename.",
      );
    const key = (path) => {
      if (
        typeof path !== "string" ||
        !/^[\w-]+(?:\.[\w-]+)*$/.test(path) ||
        path
          .split(".")
          .some(
            (name) =>
              Object.hasOwn(Object.prototype, name) || name === "prototype",
          )
      )
        throw problem(
          "Use dot-separated configuration keys for model and effort.",
        );
      return path.split(".");
    };
    const model = key(entry.model);
    const effort = Object.hasOwn(entry, "effort") ? key(entry.effort) : null;
    if (
      effort &&
      (entry.model === entry.effort ||
        entry.model.startsWith(entry.effort + ".") ||
        entry.effort.startsWith(entry.model + "."))
    )
      throw problem("Model and effort must be separate settings.");
    if (id === "__proto__") throw problem("Invalid custom home ID.");
    custom[id] = { file: entry.file, homeEnv: entry.homeEnv, model, effort };
  }
  return { custom };
}

// homePath is resolved by the very same code as the ACP launch. An agent
// with no home selector may still have a config-specific variable. An
// invalid override must never silently land in the OS user's home.
export async function locate(home, config) {
  const env = home.env;
  const directory = (key, fallback) =>
    env(key) === undefined ? fallback : absolute(env(key), key);
  const own = () => absolute(home.homePath, home.homeEnv || "this agent");
  const osHome = () => absolute(home.userHome, "the OS home");
  const xdg = () => directory("XDG_CONFIG_HOME", join(osHome(), ".config"));
  const settings = (key, fallback) => ({
    root: directory(key, join(osHome(), fallback)),
    file: "settings.json",
  });
  switch (home.type) {
    case "claude":
      return { root: own(), file: "settings.json" };
    case "gemini":
      return { root: own(), file: ".gemini/settings.json" };
    case "agy":
      return { root: own(), file: "antigravity-cli/settings.json" };
    case "kimi":
      return { root: own(), file: "config.toml" };
    case "kiro": {
      const root = directory("KIRO_HOME", join(osHome(), ".kiro"));
      const path = relative(root, osHome());
      if (path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path))
        throw problem(
          "KIRO_HOME cannot be the OS home or one of its ancestors. Choose a separate folder.",
        );
      return { root, file: "settings/cli.json" };
    }
    case "auggie":
      if (
        [
          "AUGMENT_HOME",
          "AUGGIE_HOME",
          "AUGMENT_CONFIG_DIR",
          "AUGGIE_CONFIG_DIR",
          "AUGMENT_SETTINGS_PATH",
        ].some((key) => env(key) !== undefined)
      )
        throw problem(
          "This Auggie configuration override cannot be verified. Check the agent environment.",
        );
      return { root: join(osHome(), ".augment"), file: "settings.json" };
    case "dsh":
      return { root: own(), file: "profiles/acp/cordis.patch.yml" };
    case "opencode": {
      if (env("OPENCODE_CONFIG_CONTENT"))
        throw problem(
          "OPENCODE_CONFIG_CONTENT supplies inline configuration. Edit the agent environment instead.",
        );
      if (env("OPENCODE_CONFIG") !== undefined) {
        const path = absolute(env("OPENCODE_CONFIG"), "OPENCODE_CONFIG");
        if (![".jsonc", ".json"].includes(extname(path)))
          throw problem("OPENCODE_CONFIG must name a JSON or JSONC file.");
        if (
          env("OPENCODE_CONFIG_DIR") !== undefined &&
          dirname(path) !== directory("OPENCODE_CONFIG_DIR")
        )
          throw problem(
            "OPENCODE_CONFIG and OPENCODE_CONFIG_DIR point to different folders. Choose one in the agent environment.",
          );
        return { root: dirname(path), file: basename(path) };
      }
      const root = directory("OPENCODE_CONFIG_DIR") ?? join(xdg(), "opencode");
      for (const file of ["opencode.jsonc", "opencode.json", "config.json"]) {
        if (await exists(join(root, file))) return { root, file };
      }
      return { root, file: "opencode.json" };
    }
    case "qwen":
      return settings("QWEN_HOME", ".qwen");
    case "copilot":
      return settings("COPILOT_HOME", ".copilot");
    case "codebuddy":
      return settings("CODEBUDDY_CONFIG_DIR", ".codebuddy");
    case "qoder":
      return settings("QODER_CONFIG_DIR", ".qoder");
    case "droid":
      return {
        root: directory("FACTORY_HOME_OVERRIDE", osHome()),
        file: ".factory/settings.json",
      };
    case "cursor":
      return {
        root: directory("CURSOR_CONFIG_DIR", join(osHome(), ".cursor")),
        file: "cli-config.json",
      };
    case "vibe":
      return {
        root: directory("VIBE_HOME", join(osHome(), ".vibe")),
        file: "config.toml",
      };
    case "hermes": {
      const root = directory("HERMES_HOME", join(osHome(), ".hermes"));
      if (basename(dirname(root)) !== "profiles") {
        const profile = (await readFileAt(root, "active_profile")).text?.trim();
        if (profile && profile !== "default") {
          if (
            !/^[A-Za-z0-9_-]+$/.test(profile) ||
            (await exists(join(root, "profiles", ".deleted", profile)))
          )
            throw problem("Check the active Hermes profile before editing.");
          return { root, file: "profiles/" + profile + "/config.yaml" };
        }
      }
      return { root, file: "config.yaml" };
    }
    case "goose": {
      if (env("GOOSE_PATH_ROOT") || env("GOOSE_CONFIG_DIR"))
        throw problem(
          "Goose has a custom path override. Its active config cannot be verified.",
        );
      const root =
        process.platform === "win32"
          ? join(
              absolute(env("APPDATA"), "APPDATA"),
              "Block",
              "goose",
              "config",
            )
          : join(xdg(), "goose");
      return { root, file: "config.yaml" };
    }
    case "custom": {
      const mapping = Object.hasOwn(config.custom, home.id)
        ? config.custom[home.id]
        : null;
      if (!mapping) return null;
      if (mapping.homeEnv !== home.homeEnv)
        throw problem(
          "The custom agent's home variable changed. Check the Agent config mapping.",
        );
      return { root: own(), file: mapping.file, mapping };
    }
    default:
      return null;
  }
}
