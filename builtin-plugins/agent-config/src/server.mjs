import { extname } from "node:path";
import { dshIndex, dshSelectionId, nativeSettings } from "./adapters.mjs";
import {
  checkSize,
  conflict,
  digest,
  problem,
  readFileAt,
  replace,
} from "./files.mjs";
import { parseNative, patchNative, record } from "./formats.mjs";
import { launchPins, preview } from "./preview.mjs";
import { locate, nativeHome, parseConfig } from "./targets.mjs";

function formatOf(home, file) {
  const extension = extname(file).slice(1);
  if (extension === "yml") return "yaml";
  return ["opencode", "auggie"].includes(home.type) ? "jsonc" : extension;
}

function inputOf(file, format, dsh) {
  return file?.text ?? (dsh ? "[]\n" : format === "toml" ? "" : "{}\n");
}

async function snapshot(home, config) {
  home = nativeHome(home, config);
  const target = await locate(home, config);
  const origin = "agent:" + home.id;
  const info = {
    origin,
    label: home.label,
    type: home.type,
    name: home.typeName,
  };
  if (!target) return { info: { ...info, ...preview(home), path: null } };
  const format = formatOf(home, target.file);
  const dsh = home.type === "dsh";
  const profile = await readFileAt(target.root, target.file, {
    optionalFolder: dsh,
  });
  let file = profile;
  const shared = dsh ? await readFileAt(target.root, "cordis.patch.yml") : null;
  const base = dsh
    ? await readFileAt(target.root, "profiles/acp/cordis.yml", {
        optionalFolder: true,
      })
    : null;
  let parsed, native, issue;
  try {
    parsed = parseNative(inputOf(profile, format, dsh), format, dsh);
    let layers = dsh
      ? [
          ...parseNative(inputOf(base, format, true), format, true).data,
          ...parsed.data,
        ]
      : undefined;
    if (shared) {
      // If a layer is malformed the full-file editor must open exactly
      // that layer for repair, never an otherwise valid sibling.
      file = shared;
      const top = parseNative(inputOf(shared, format, true), format, true);
      layers = [...layers, ...top.data];
      if (dshIndex(top.data, dshSelectionId(layers)) >= 0) parsed = top;
      else file = profile;
    }
    native = nativeSettings(home, target, parsed.data, layers);
  } catch (error) {
    if (error.code !== "invalid-input") throw error;
    issue = error.message;
  }
  if (!file)
    throw problem(
      "DeepSeek has no ACP profile directory. Initialize that profile in this home first.",
    );
  const pins = launchPins(home, native);
  // Include the origin, both DeepSeek layers, and custom mapping. Equal file
  // contents in two homes do not authorize saving one with the other's form.
  const version = digest(
    origin,
    home.revision,
    home.type,
    home.homeEnv,
    home.homePath,
    target,
    pins,
    profile?.revision,
    shared?.revision,
    base?.revision,
  );
  return {
    file,
    content: inputOf(file, format, dsh),
    parsed,
    native,
    pins,
    info: {
      ...info,
      ...preview(home, native, pins),
      path: file.path,
      version,
      exists: file.text !== null,
      format,
      shared: file === shared,
      issue: issue ?? null,
    },
  };
}

function editsFor(state, changes) {
  if (!state.native || !record(changes) || !Object.keys(changes).length)
    throw problem("Choose settings to change or use the file editor.");
  const clean = {};
  for (const [key, value] of Object.entries(changes)) {
    if (!Object.hasOwn(state.info.fields, key) || state.pins[key])
      throw problem("This field cannot be changed here.");
    if (
      value !== null &&
      (typeof value !== "string" ||
        !value.trim() ||
        value.length > 512 ||
        /[\x00-\x1f]/.test(value))
    )
      throw problem("Enter a single-line value or clear the field.");
    clean[key] = value?.trim() ?? null;
  }
  return state.native.edit(clean);
}

function review(state, params) {
  if (!state.file) throw problem("No editor is configured for this agent.");
  if (state.info.version !== params.version) throw conflict();
}

export default {
  inject: ["codex-deck.agents", "bridge"],
  provides: ["codex-deck.agent-config"],
  config: { parse: parseConfig },
  apply(ctx) {
    const agents = ctx.use("codex-deck.agents");
    async function access(params, work, draft = false) {
      const origin = params?.origin;
      if (
        !ctx.home.isMain ||
        typeof origin !== "string" ||
        !/^agent:[\w-]{1,40}$/.test(origin)
      )
        throw problem("Select an agent home first.");
      const homes = await ctx.use("bridge").homes();
      if (!homes.some((item) => item.kind === "agent" && item.id === origin))
        throw problem(
          "The agent home is unavailable. Check the plugin’s Works in setting.",
          "not-found",
        );
      // Never accept a directory, config filename, environment or agent type
      // from the service caller. The Agents store owns that mapping.
      return agents.withConfigHome(origin.slice(6), async (readHome) => {
        ctx.signal.throwIfAborted();
        const load = async () => {
          const home = await readHome();
          try {
            return await snapshot(home, ctx.config);
          } catch (error) {
            if (!draft) throw error;
            // An unverified path must never become a writable fallback.
            // A draft can still offer ACP options or explicitly entered IDs.
            const issue =
              error.code === "invalid-input"
                ? error.message
                : "Could not read the agent config. Check its location and permissions.";
            return {
              info: {
                origin,
                type: home.type,
                ...preview(home),
                path: null,
                issue,
              },
            };
          }
        };
        return work(await load(), load);
      });
    }
    const service = {
      inspect(params) {
        return access(params, (state) => state.info, params?.draft === true);
      },
      // Full text may include credentials. Only requested via Edit file.
      readFile(params) {
        return access(params, (state) => {
          review(state, params);
          return { content: state.content };
        });
      },
      async save(params, call) {
        const result = await access(params, async (state, load) => {
          review(state, params);
          const fullFile = Object.hasOwn(params, "content");
          if (fullFile === Object.hasOwn(params, "changes"))
            throw problem("Choose one editing mode.");
          const content = fullFile
            ? params.content
            : patchNative(state.parsed, editsFor(state, params.changes));
          checkSize(content);
          parseNative(content, state.info.format, state.info.type === "dsh");
          if (content === state.file.text) return state.info;
          await replace(state.file, content, async () => {
            review(await load(), params);
            ctx.signal.throwIfAborted();
            call?.signal?.throwIfAborted();
          });
          return (await load()).info;
        });
        ctx.ui.push("changed", { origin: result.origin });
        return result;
      },
    };
    ctx.provide("codex-deck.agent-config", service, {
      expose: ["inspect", "readFile", "save"],
    });
  },
};
